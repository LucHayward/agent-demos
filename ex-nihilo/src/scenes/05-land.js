/* ─────────────────────────────────────────────────────────────────────────────
   ACT 5 — RAIN.  A mountain range made by a million years of simulated weather.

   A worker lifts the ground and lets rivers cut it down again: stream-power erosion on 262,144 points, solved implicitly
   from the outlets upwards (Braun & Willett 2013). What becomes too steep slides. It sends 33 frames of that history, then carves the present day once
   more on finer meshes. That simulates valleys and ravines down to about 25 m, or 50 m on weaker machines. Finer furrows
   are drawn along the simulated slopes, and earlier ages already wear the small ravines of the present, scaled by their own
   slopes. The colours of the cliffs are the hard and soft layers of rock that the rivers met.

   The GPU blends the frames and ray-marches the height map (Tevs et al. 2008). Only trees and bubbles are made of triangles,
   and the ribbons that carry the rivers into their map. Whatever follows from the shape of the land and the Sun is kept in
   maps: shadows, skylight, light from the slopes opposite. Air, fog and the storm are marched at a fraction of the size.

   Metres and years. x runs east, y up, z south; the lake lies at y = 0, and the land repeats every 25.6 km.
   ───────────────────────────────────────────────────────────────────────────── */
E.scene('land', E => {
  const SIZE = 25600, KEYS = 33, YEARS = 1.28e6;                       // width of the world; frames of history, and the time they span
  const SHORE = 0.55;                                                  // height of the lake above the sea, km: the air is thinner up here
  const GRID = E.q > 1 ? 2048 : 1024, LEVELS = 8;                      // points across the height map; levels in its pyramid of maxima
  const SCALE = [0.7, 0.7, 1, 1.25][E.q];                              // size of the drawn picture; weaker machines rebuild the full size over several frames

  /* ── the simulation ────────────────────────────────────────────────────── */
  // Runs in a worker, so it closes over nothing. The domain is a torus: the world has no edge.
  const evolve = async function (o, post) {
    const { size, seed } = o, T = 64;
    const DX = [0, 0, -1, 1, -1, 1, -1, 1], DZ = [-1, 1, 0, 0, -1, -1, 1, 1];
    const clamp = (x, a, b) => x < a ? a : x > b ? b : x, wrap = x => x - size * Math.round(x / size);
    const ramp = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
    const hash = (x, y, s) => {
      let a = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(s + seed * 101, 0x9E3779B1);
      a ^= a >>> 15; a = Math.imul(a, 0x85ebca6b); a ^= a >>> 13; a = Math.imul(a, 0xc2b2ae35); return ((a ^ (a >>> 16)) >>> 0) / 4294967296;
    };
    // Value noise that repeats p times across the domain, −½..½, and its fractal sum.
    const noise = (u, v, p, s) => {
      const x = u * p, y = v * p, i = Math.floor(x), j = Math.floor(y), f = x - i, g = y - j, w = k => ((k % p) + p) % p;
      const a = f * f * (3 - 2 * f), b = g * g * (3 - 2 * g);
      const A = hash(w(i), w(j), s), B = hash(w(i + 1), w(j), s), C = hash(w(i), w(j + 1), s), D = hash(w(i + 1), w(j + 1), s);
      return A + (B - A) * a + (C - A) * b + (A - B - C + D) * a * b - 0.5;
    };
    const fbm = (u, v, p, octaves, s) => {
      let r = 0, a = 1, t = 0;
      for (let k = 0; k < octaves; k++, p *= 2, a *= 0.5) { r += a * noise(u, v, p, s + k); t += a; }
      return r / t;
    };

    // Nodes sit at jittered positions: on a square lattice, valleys line up with the axes (Braun & Sambridge 1997).
    // The jitter repeats every 64 nodes, so that the link lengths and the smoothing weights fit in the cache.
    const jx = new Float32Array(T * T), jz = new Float32Array(T * T), inv = new Float32Array(T * T * 8), blur = new Float32Array(T * T * 9);
    for (let i = 0; i < T * T; i++) { jx[i] = 0.8 * (hash(i, 1, 0) - 0.5); jz[i] = 0.8 * (hash(i, 2, 0) - 0.5); }
    for (let j = 0; j < T; j++) for (let i = 0; i < T; i++) {
      const a = j * T + i, at = (p, q) => ((j + q) & 63) * T + ((i + p) & 63);
      for (let k = 0; k < 8; k++) {
        const b = at(DX[k], DZ[k]);
        inv[a * 8 + k] = 1 / Math.sqrt((DX[k] + jx[b] - jx[a]) ** 2 + (DZ[k] + jz[b] - jz[a]) ** 2);
      }
      let t = 0;
      for (let k = 0; k < 9; k++) {
        const p = k % 3 - 1, q = (k / 3 | 0) - 1, b = at(p, q);
        t += blur[a * 9 + k] = Math.exp(-2.2 * ((p + jx[b]) ** 2 + (q + jz[b]) ** 2));
      }
      for (let k = 0; k < 9; k++) blur[a * 9 + k] /= t;
    }
    // Hardness of the rock layers, by depth in the original pile.
    const beds = new Float32Array(1024).map((_, i) => o.beds * 2.4 * fbm(i / 1024, 0.37, 24, 4, 91));

    const mesh = n => {
      const N = n * n, m = n - 1, dx = size / n, cell = dx * dx;
      const h = new Float64Array(N), A = new Float64Array(N), U = new Float32Array(N), K = new Float32Array(N);   // height, drainage area, uplift, erodibility
      // Steepest slope that stands; what turns height into depth in the pile of rock.
      const S = new Float32Array(N), P = new Float32Array(N);
      const lake = new Uint8Array(N), rcv = new Int32Array(N), link = new Uint8Array(N), order = new Int32Array(N);
      const nd = new Uint8Array(N), basin = new Int32Array(N), nbr = new Int32Array(8);
      const tile = i => ((i / n | 0) & 63) * T + (i & 63), dist = i => dx / inv[tile(i) * 8 + link[i]];
      const X = i => ((i & m) + 0.5 + jx[tile(i)]) * dx, Z = i => ((i / n | 0) + 0.5 + jz[tile(i)]) * dx;
      const around = i => {
        const x = i & m, y = i - x, u = (y - n + N) % N, d = (y + n) % N, l = (x - 1) & m, r = (x + 1) & m;
        nbr[0] = u + x; nbr[1] = d + x; nbr[2] = y + l; nbr[3] = y + r; nbr[4] = u + l; nbr[5] = u + r; nbr[6] = d + l; nbr[7] = d + r;
      };

      // Where does the water of each node go, how much passes through it, and in which order do nodes drain into each other?
      const route = () => {
        const pits = [];
        for (let j = 0; j < n; j++) {
          const up = ((j - 1) & m) * n, md = j * n, dn = ((j + 1) & m) * n, tj = (j & 63) * T;
          for (let i = 0; i < n; i++) {
            const c = md + i; if (lake[c]) { rcv[c] = c; continue; }
            const l = (i - 1) & m, r = (i + 1) & m, z = h[c], e = (tj + (i & 63)) * 8;
            // Unrolled: this is the hottest loop of the worker.
            let best = 0, k = 0, b = c, s;
            s = (z - h[up + i]) * inv[e];     if (s > best) { best = s; b = up + i; k = 0; }
            s = (z - h[dn + i]) * inv[e + 1]; if (s > best) { best = s; b = dn + i; k = 1; }
            s = (z - h[md + l]) * inv[e + 2]; if (s > best) { best = s; b = md + l; k = 2; }
            s = (z - h[md + r]) * inv[e + 3]; if (s > best) { best = s; b = md + r; k = 3; }
            s = (z - h[up + l]) * inv[e + 4]; if (s > best) { best = s; b = up + l; k = 4; }
            s = (z - h[up + r]) * inv[e + 5]; if (s > best) { best = s; b = up + r; k = 5; }
            s = (z - h[dn + l]) * inv[e + 6]; if (s > best) { best = s; b = dn + l; k = 6; }
            s = (z - h[dn + r]) * inv[e + 7]; if (s > best) { best = s; b = dn + r; k = 7; }
            rcv[c] = b; link[c] = k; if (b === c) pits.push(c);
          }
        }
        if (pits.length) spill(pits);
        nd.fill(0); A.fill(cell);
        for (let i = 0; i < N; i++) if (rcv[i] !== i) nd[rcv[i]]++;
        let tail = 0; for (let i = 0; i < N; i++) if (!nd[i]) order[tail++] = i;                                 // sources first, outlets last
        for (let k = 0; k < tail; k++) { const i = order[k], r = rcv[i]; if (r !== i) { A[r] += A[i]; if (!--nd[r]) order[tail++] = r; } }
      };
      // Closed depressions fill up and spill over their lowest pass: a minimum spanning tree over the basins (Cordonnier et al. 2019).
      const spill = pits => {
        const nb = pits.length + 1, pass = new Map(); basin.fill(-1);
        for (let i = 0; i < N; i++) if (lake[i]) basin[i] = 0;
        pits.forEach((p, k) => { basin[p] = k + 1; });
        for (let i = 0; i < N; i++) if (basin[i] < 0) {
          let e = i; while (basin[e] < 0) e = rcv[e];
          const b = basin[e]; for (e = i; basin[e] < 0; e = rcv[e]) basin[e] = b;
        }
        for (let i = 0; i < N; i++) {
          const b = basin[i]; if (!b) continue; around(i);
          for (let k = 0; k < 8; k++) {
            const j = nbr[k], c = basin[j]; if (c === b) continue;
            const z = Math.max(h[i], h[j]), key = b < c ? b * nb + c : c * nb + b, old = pass.get(key); if (!old || z < old.z) pass.set(key, { z, i, j });
          }
        }
        const root = Int32Array.from({ length: nb }, (_, k) => k), tree = Array.from({ length: nb }, () => []);
        const find = x => { while (root[x] !== x) x = root[x] = root[root[x]]; return x; };
        for (const { i, j } of [...pass.values()].sort((a, b) => a.z - b.z)) {
          const a = find(basin[i]), b = find(basin[j]); if (a === b) continue;
          root[a] = b; tree[basin[i]].push([j, i]); tree[basin[j]].push([i, j]);
        }
        const todo = [0], seen = new Uint8Array(nb); seen[0] = 1;
        while (todo.length) for (const [from, to] of tree[todo.pop()]) {
          const b = basin[from]; if (seen[b]) continue; seen[b] = 1; todo.push(b);
          // Turn the path from pass to pit round.
          for (let i = from, t = to; ;) { const next = rcv[i]; around(i); rcv[i] = t; link[i] = nbr.indexOf(t); if (next === i) break; t = i; i = next; }
        }
      };
      // One step of  ∂h/∂t = U − K √A S,  solved implicitly from the outlets upwards in O(N) (Braun & Willett 2013).
      // Slopes that are too steep to stand fail as landslides; debris flows lower that limit where water gathers (Stock & Dietrich 2003).
      const step = dt => {
        route();
        for (let k = N - 1; k >= 0; k--) {
          const i = order[k], r = rcv[i]; if (r === i) continue;
          const d = dist(i), z = h[i] + U[i] * o.uplift * dt, hr = h[r]; P[i] -= U[i] * o.uplift * dt; if (z <= hr) { h[i] = z; continue; }
          const bed = beds[(z + P[i]) * 0.7 & 1023], root = Math.sqrt(A[i]), f = K[i] * o.rain * (1 + bed) * root * dt / d, v = (z + f * hr) / (1 + f);
          const limit = hr + d * S[i] * (1 - 0.3 * bed) * (0.5 + 0.5 / (1 + o.debris * 1e-3 * root));
          h[i] = Math.max(Math.min(v, limit), Math.min(h[i], o.floor));
        }
        const c = Math.min(0.2, o.creep * dt / cell);                                                            // soil creeps downhill: diffusion
        for (let q = 0; q < 2; q++) for (let j = 0; j < n; j++) {
          const up = ((j - 1) & m) * n, md = j * n, dn = ((j + 1) & m) * n;
          for (let i = (j + q) & 1; i < n; i += 2) if (!lake[md + i])
            h[md + i] += c * (h[up + i] + h[dn + i] + h[md + ((i - 1) & m)] + h[md + ((i + 1) & m)] - 4 * h[md + i]);
        }
      };

      // Height at any position (in node units), and at every point of the regular lattice: Gaussian weights over 3 × 3 nodes.
      const at = (x, y) => {
        const i0 = Math.round(x), j0 = Math.round(y); let s = 0, t = 0;
        for (let j = j0 - 1; j <= j0 + 1; j++) for (let i = i0 - 1; i <= i0 + 1; i++) {
          const q = (j & 63) * T + (i & 63), a = i + jx[q] - x, b = j + jz[q] - y, w = Math.exp(-2.2 * (a * a + b * b));
          s += w * h[(j & m) * n + (i & m)]; t += w;
        }
        return s / t;
      };
      const lattice = f => {
        const out = new Float32Array(N), w = blur;
        for (let j = 0; j < n; j++) {
          const up = ((j - 1) & m) * n, md = j * n, dn = ((j + 1) & m) * n, tj = (j & 63) * T;
          for (let i = 0; i < n; i++) {
            const l = (i - 1) & m, r = (i + 1) & m, b = (tj + (i & 63)) * 9;
            out[md + i] = w[b] * f[up + l] + w[b + 1] * f[up + i] + w[b + 2] * f[up + r]
              + w[b + 3] * f[md + l] + w[b + 4] * f[md + i] + w[b + 5] * f[md + r] + w[b + 6] * f[dn + l] + w[b + 7] * f[dn + i] + w[b + 8] * f[dn + r];
          }
        }
        return out;
      };

      // What the picture needs: the ground with gravel filling the drowned valleys up to the lake, and the rivers as smooth lines.
      // minArea: smallest catchment that shows a river; thin: keep one point in so many; wander: how freely rivers bend where there is no gravel.
      // On young land, where they do, water also stands in every hollow up to its sill, until the river that runs out has cut through that.
      const survey = (minArea, thin, wander = 0) => {
        route();
        const fill = new Float32Array(N), level = new Float32Array(N), river = 1.5e6;                            // river: catchment that keeps a gravel bed, m²
        const full = new Float32Array(N), deep = new Float32Array(N).fill(-10);                                  // level of standing water, depth below it, m
        for (let k = N - 1; k >= 0; k--) {
          const i = order[k], r = rcv[i], z = h[i], s = 9;
          if (r === i) level[i] = z;
          else if (A[i] > river) level[i] = level[r] < -20 && z < -150 ? z : Math.max(z, Math.max(level[r], -4) + 0.0045 * dist(i));
          else level[i] = level[r] + 0.05 * dist(i);
          full[i] = r === i ? z : Math.max(z, full[r]);
          if (wander && full[i] > z && full[i] > 0) { deep[i] = Math.min(10, full[i] - z); level[i] = fill[i] = full[i]; continue; }
          const e = level[i] - z; fill[i] = e > 4 * s ? level[i] : e < -4 * s ? z : z + s * Math.log(1 + Math.exp(e / s));   // smooth maximum
        }
        for (let i = 0; i < N; i++) {                                                                            // the shore
          if (deep[i] <= 0) continue;
          around(i); for (const j of nbr) if (deep[j] < 0) deep[j] = Math.max(deep[j], Math.min(-0.5, full[i] - h[j]));
        }
        const list = [], main = new Int32Array(N).fill(-1), x = new Float32Array(N), z = new Float32Array(N), len = new Float32Array(N);
        for (let k = N - 1; k >= 0; k--) { const i = order[k]; if (A[i] > minArea && rcv[i] !== i && level[i] > -3) list.push(i); }     // outlets first
        for (const i of list) { const r = rcv[i]; if (main[r] < 0 || A[i] > A[main[r]]) main[r] = i; x[i] = X(i); z[i] = Z(i); len[i] = len[r] + dist(i); }
        // Smooth each line, then let it wander over whatever flat ground there is.
        for (let q = 0; q < 6 * thin * thin + wander; q++) for (const i of list) {
          const r = rcv[i], d = main[i]; if (d < 0 || rcv[r] === r || level[r] <= -3) continue;
          x[i] += 0.25 * (wrap(x[r] - x[i]) + wrap(x[d] - x[i])); z[i] += 0.25 * (wrap(z[r] - z[i]) + wrap(z[d] - z[i]));
        }
        const ox = new Float32Array(N), oz = new Float32Array(N), join = new Int32Array(N), away = new Float32Array(N);
        for (const i of list) {
          const r = rcv[i], d = main[i] < 0 ? i : main[i], a = wrap(x[r] - x[d]), b = wrap(z[r] - z[d]), l = Math.sqrt(a * a + b * b) + 1e-6;
          const u = x[i] / size, v = z[i] / size, deep = Math.max(wander, level[i] - h[i]), big = A[i] > 2e7;
          // a big river swings in wide bends, a stream in tight ones; both run straight into the lake
          const swing = Math.min(260, 1.3 * deep) * 3 * fbm(u, v, 24, 2, 101) + (big ? Math.min(140, 2 * deep) * noise(u, v, 56, 103) : 0);
          const w = swing * ramp(0, 600, len[i]) + (big ? 0 : Math.min(90, 5 * deep) * noise(u, v, Math.min(300, n >> 3), 103) * ramp(0, 150, len[i]));
          const own = main[r] === i; join[i] = own ? join[r] : r; away[i] = dist(i) + (own ? away[r] : 0);
          // A tributary follows the river it joins.
          const f = Math.exp(-away[i] / (big ? 350 : 90));
          ox[i] = -b / l * w * (1 - f) + ox[join[i]] * f; oz[i] = a / l * w * (1 - f) + oz[join[i]] * f;
        }
        for (const i of list) { x[i] += ox[i]; z[i] += oz[i]; }
        // Gravel settles smooth, and the rivers run on it.
        const rock = lattice(h), height = lattice(fill), loose = [];
        for (let i = 0; i < N; i++) if (height[i] - rock[i] > 3) loose.push(i);
        for (let q = 0; q < 6 * thin; q++) for (const i of loose) {
          const c = i & m, y = i - c;
          height[i] = 0.2 * (height[i] + height[(y - n + N) % N + c] + height[(y + n) % N + c] + height[y + ((c - 1) & m)] + height[y + ((c + 1) & m)]);
        }
        for (const i of list) {
          if (A[i] < river) continue;
          const a = x[i] / dx - 0.5, b = z[i] / dx - 0.5, p = Math.floor(a), q = Math.floor(b), f = a - p, g = b - q;
          const H = (s, t) => height[((q + t) & m) * n + ((p + s) & m)];
          const ground = (H(0, 0) * (1 - f) + H(1, 0) * f) * (1 - g) + (H(0, 1) * (1 - f) + H(1, 1) * f) * g;
          level[i] = Math.max(level[rcv[i]] + 5e-4 * dist(i), Math.min(level[i] + 1, ground - 0.5));
        }
        // Keep every thin-th point of each line, and those where rivers meet or end.
        const keep = new Uint8Array(N), run = new Uint16Array(N), line = [], flow = [], area = []; let total = 0;
        for (let k = list.length - 1; k >= 0; k--) {
          const i = list[k], r = rcv[i]; run[i]++;
          if (main[i] < 0 || run[i] >= thin || keep[i] || rcv[r] === r || level[r] <= -3) { keep[i] = 1; run[i] = 0; }
          if (main[r] === i) run[r] = run[i]; else keep[r] = 1;
        }
        for (const i of list) {
          if (!keep[i]) continue;
          let r = rcv[i]; while (!keep[r] && rcv[r] !== r && level[r] > -3) r = rcv[r];
          if (level[r] <= -3 || rcv[r] === r) continue;
          line.push(x[i], z[i], x[i] + wrap(x[r] - x[i]), z[i] + wrap(z[r] - z[i])); flow.push(level[i], level[r], len[i], len[r]);
          area.push(A[i] * 1e-6, A[r] * 1e-6); if (A[i] > 2e6) total += len[i] - len[r];
        }
        let top = 0; for (let i = 0; i < N; i++) top = Math.max(top, h[i], height[i]);
        const lakes = wander ? Uint8Array.from(lattice(deep), d => 128.5 + 12 * d) : null;                       // 1 above 128 for every 8 cm of water
        return { height, lakes, line: Float32Array.from(line), flow: Float32Array.from(flow), area: Float32Array.from(area), top, total };
      };
      return { n, N, dx, h, A, U, K, S, P, lake, rcv, X, Z, dist, step, at, survey };
    };

    // The stage: a lake in a long trough, a range front to the north, a fault to the south, and knots of hard granite that will stand as peaks.
    // Seed 1, the land of the film, is laid out by hand; other seeds shift every part of it.
    const stage = M => {
      const TAU = 2 * Math.PI, near = x => Math.abs(x - Math.round(x)), dice = k => seed === 1 ? 0 : hash(k, 3, 99) - 0.5;
      const granite = [
        [9200, 5200, 2100], [15800, 6400, 1500], [4300, 7400, 1700], [21500, 4200, 1900], [16500, 21800, 1500], [6800, 22800, 1600], [23800, 22500, 1700],
      ].map(([x, z, r], k) => [x + dice(k) * 9000, z + dice(k + 10) * 4500, r * (1 + 0.5 * dice(k + 20))]);
      for (let i = 0; i < M.N; i++) {
        const u = M.X(i) / size, v = M.Z(i) / size;
        const axis = 0.5 + 0.055 * Math.sin(TAU * (u + dice(31)) + 0.6) + 0.024 * Math.sin(2 * TAU * (u + dice(32)) + 2.1);
        let d = v - axis + 0.045 * fbm(u, v, 5, 3, 11); d -= Math.round(d);
        // Place along the trough; distance from its axis.
        const along = near(u - 0.44 + dice(33)), km = Math.abs(d) * size / 1000, north = d < 0;
        // Half-width of the lake; distance from its shore.
        const half = 0.35 + 0.5 * (noise(u, 0.5, 5, 21) + 0.5), a = km - half * ramp(0.40, 0.33, along);
        // The watershed; beyond the lake, a sinking trough.
        const far = ramp(9, 12.6, km), end = ramp(0.33, 0.47, along) * ramp(3.0, 0.8, km);
        const lift = (north ? ramp(0, 1.8, a) * (0.6 + 0.4 * ramp(1.5, 5.5, a)) : 0.1 + 0.68 * ramp(0.8, 7, a)) * (1 - far) + 0.76 * far;
        const crack = near(u - 0.475 - dice(34) - 0.035 * Math.sin((v - 0.5) * 17)) * size / 1000;
        const fault = north ? 0 : ramp(0.9, 0.2, crack) * ramp(0, 1, a) * ramp(12, 9.5, km);
        let hard = 0;
        for (const [x, z, r] of granite) {
          const away = Math.sqrt(wrap(M.X(i) - x) ** 2 + wrap(M.Z(i) - z) ** 2) * (1 + 0.8 * fbm(u, v, 12, 3, 35));
          hard = Math.max(hard, ramp(r * 1.5, r * 0.5, away));
        }
        M.lake[i] = a < 0 && along < 0.40 ? 1 : 0;
        M.U[i] = 2.2e-3 * lift * (1 - 0.92 * end) * (1 + 0.7 * fbm(u, v, 3, 3, 31)) * (1 + 0.35 * hard);         // m per year
        M.K[i] = 4.6e-6 * (1 + 0.7 * fbm(u, v, 9, 4, 41)) * (1 + 1.5 * fault + 2 * end) * (1 - 0.6 * hard);      // per year
        M.S[i] = (0.95 + 0.3 * fbm(u, v, 24, 3, 51)) * (1 + 0.35 * hard);
        M.P[i] = 4000 + 500 * Math.sin(TAU * u + 1) + 380 * Math.sin(TAU * v + 2.2) + 160 * fbm(u, v, 5, 3, 81);
        const bed = -200, shore = Math.min(1, Math.max(0, a) / 1.4);
        M.h[i] = M.lake[i] ? bed : bed + shore * (30 - bed) + 240 * ramp(0, 11, a) + 130 * fbm(u, v, 6, 5, 61) - 60 * fault - 60 * end + 0.8 * hash(i, 5, 71);
      }
    };
    // For the tests: a uniform block, U = 1 mm/yr and K = 10⁻⁵/yr, draining to one straight edge. Its steady state is known.
    const block = M => {
      for (let i = 0; i < M.N; i++) { M.lake[i] = i < M.n ? 1 : 0; M.U[i] = 1e-3; M.K[i] = 1e-5; M.S[i] = 1e9; M.h[i] = M.lake[i] ? 0 : 1 + hash(i, 5, 71); }
    };

    const M = mesh(o.n), every = o.steps / (o.keys - 1);
    if (o.from) for (const k in o.from) M[k].set(o.from[k]); else (o.block ? block : stage)(M);
    for (let k = 0; k <= o.steps; k++) {
      const young = k < 12 * every;                                    // on the young plain, small streams show and rivers wander
      if (o.keys && k % every === 0) {
        const rock = k === 0 && { beds, pile: M.P.slice(), lift: M.U.slice() };
        post({ key: k / every, ...M.survey(young ? 0.15e6 : 2e6, 1, 25 * ramp(12, 6, k / every)), ...rock });
      }
      if (k < o.steps) M.step(o.dt);
    }
    // Carve the present day again on finer meshes, down to small ravines.
    let F = M;
    for (const [n, count, dt] of o.fine) {
      const G = mesh(n), q = F.n - 1;
      for (let i = 0; i < G.N; i++) {
        const x = G.X(i) / F.dx - 0.5, y = G.Z(i) / F.dx - 0.5, p = (Math.round(y) & q) * F.n + (Math.round(x) & q);
        for (const f of ['lake', 'U', 'K', 'S', 'P']) G[f][i] = F[f][p];
        G.h[i] = F.lake[p] ? F.h[p] : F.at(x, y) + 0.12 * G.dx * (hash(i, 7, 7) - 0.5);
      }
      for (let k = 0; k < count; k++) G.step(dt);
      F = G;
    }
    const { h, U, K, S, P, lake, A, rcv } = M, land = F === M ? M.survey(2e6, 1) : F.survey(0.6e6, 2);
    return { ...land, state: { h, U, K, S, P, lake }, ...(o.block && { A, rcv, reach: Float32Array.from(h, (_, i) => M.dist(i)) }) };
  };

  /* ── shaders: the land as data ─────────────────────────────────────────── */
  E.glsl.land = `
    #include <atmosphere>
    #define GRID ${GRID}
    const float SIZE = ${SIZE}.0, DX = SIZE/float(GRID), SHORE = ${SHORE}, SUN = 22.0;
    // uShade: height, how high the shadows of the Sun's two limbs reach, and what turns height into depth in the pile of rock.
    uniform sampler2D uH, uTall, uShade, uSky, uLight, uAmb, uFlow, uTile;
    // uShadows: noise above which clouds hide the Sun, and how well they do.
    uniform vec3 uSun; uniform vec2 uWind, uShadows; uniform float uTime, uHaze, uGloom, uTop, uPeak; uniform vec2 uDeck;
    // The land repeats every 25.6 km. In the film, ranges beyond the lake are lowered here and there, so that the second does not look like the first.
    uniform float uVaried;
    float lowered(vec2 p){ return p.y > -3000.0 ? 1.0 : 1.0 - uVaried*smoothstep(-3000.0, -12000.0, p.y)
      *(0.28 + 0.16*sin(p.x/1500.0 + 0.7) + 0.12*sin(p.x/2300.0 + p.y/4000.0)); }
    float height(vec2 p){ return textureLod(uH, p/SIZE, 0.0).r*lowered(p); }
    // The view averages jittered frames, so there textures may be finer than a pixel.
    float crisp = 1.0;
    // How far a pixel stretches over the ground along the view, per metre of its width.
    vec2 slant = vec2(0);
    vec4 tile(vec2 p, float scale, float px){ return textureLod(uTile, p/scale, max(0.0, log2(px*crisp/scale*512.0))); }  // px: metres per pixel
    // Rivers near p: distance from the centre line, half-width, distance along, water level above the smooth land. The sign tells the banks apart, so it also
    // flips half-way between two rivers, where filtering would draw a third one: there all four texels take the sign of the first.
    // across: the direction in which the distance grows.
    vec4 flow(vec2 p, out vec2 across){
      vec2 g = p/25.0 - 0.5, t = fract(g); ivec2 i = ivec2(floor(g));
      vec4 a = texelFetch(uFlow, i & 1023, 0), b = texelFetch(uFlow, (i + ivec2(1, 0)) & 1023, 0);
      vec4 c = texelFetch(uFlow, (i + ivec2(0, 1)) & 1023, 0), d = texelFetch(uFlow, (i + 1) & 1023, 0);
      vec3 x = vec3(b.x, c.x, d.x); x *= mix(vec3(1), vec3(-1), step(x*a.x, vec3(-0.001))*step(42.0, abs(x) + abs(a.x)));
      b.x = x.x; c.x = x.y; d.x = x.z; across = normalize(vec2(b.x - a.x + d.x - c.x, c.x - a.x + d.x - b.x) + 1e-4);
      return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
    }
    vec4 flow(vec2 p){ vec2 across; return flow(p, across); }
    // Ground normal and curvature (positive in hollows) from differences over e metres.
    vec4 relief(vec2 p, float e){
      float c = height(p), l = height(p - vec2(e, 0)), r = height(p + vec2(e, 0)), u = height(p - vec2(0, e)), d = height(p + vec2(0, e));
      return vec4(normalize(vec3(l - r, 2.0*e, u - d)), (l + r + u + d - 4.0*c)/e);
    }
    // Sunlight at altitude y, after the atmosphere and the haze: the lower row of a small table, see land.light. The upper row is the mean of the sky.
    vec3 sunAt(float y){ return textureLod(uLight, vec2(clamp(y, 0.0, 6400.0)/6502.0 + 0.0078, 0.25), 0.0).rgb; }
    vec3 meanSky(){ return texelFetch(uLight, ivec2(0, 1), 0).rgb; }
    // Share of the Sun that reaches a point y metres above the ground at p: mountains in the way, then clouds racing overhead, averaged over “blur” metres.
    float sunlight(vec3 p, float y, float blur){
      vec3 s = textureLod(uShade, p.xz/SIZE, 0.0).xyz; float m = 0.5*(s.y + s.z), r = 0.5*(s.z - s.y) + 3.0, open = 1.0 - smoothstep(-r, r, m - r - y);
      if (uShadows.y == 0.0 || open == 0.0) return open;
      vec2 q = p.xz + uWind + uSun.xz/max(uSun.y, 0.1)*max(2300.0 - p.y, 0.0);
      float c = tile(q, 17000.0, blur).r*0.7 + tile(q, 5300.0, blur).g*0.3, soft = min(blur*3e-5, 0.1);
      return open*(1.0 - uShadows.y*smoothstep(-soft, 0.09 + soft, c - uShadows.x));
    }
    float sunlight(vec3 p, float y){ return sunlight(p, y, 1.0); }
    vec2 skyUV(vec3 d){ float e = asin(clamp(d.y, -1.0, 1.0)); return vec2(atan(d.z, d.x)/TAU, 0.5 + 0.5*sign(e)*sqrt(abs(e)/(0.5*PI))); }
    // Clear air, and before it the deck of rain cloud, HIGH metres above us. Its southern edge lies uDeck.x metres ahead and draws
    // off to the north, in shreds as uDeck.y grows; beyond 40 km it ends, so that a slit of light stays open along the horizon.
    const float HIGH = 1200.0;
    float deck(vec3 d, float fray){
      float ahead = HIGH/max(d.y, 0.01);
      return uGloom*smoothstep(-0.3, 0.3, min((-d.z*ahead - uDeck.x)/(abs(uDeck.x) + 3000.0), 0.9) + fray - uDeck.y)
        *smoothstep(0.012, 0.052, d.y + 0.075*fray); }
    const vec3 SLATE = vec3(0.088, 0.100, 0.122);
    vec3 sky(vec3 d){
      vec3 c = textureLod(uSky, skyUV(d), 0.0).rgb; if (uGloom == 0.0) return c;
      return mix(mix(c, vec3(luma(c)), 0.6*uGloom), SLATE, deck(d, 0.0)*0.94);               // light that went to and fro between cloud and ground is grey
    }`;
  // Quadtree walk over the pyramid of maxima (Tevs et al. 2008), ending in an exact ray / bilinear-patch intersection.
  E.glsl['land-march'] = `
    float march(vec3 ro, vec3 rd, float t, float tmax, float px, int steps){
      vec3 o = vec3(ro.xz/DX - 0.5, ro.y), d = vec3(rd.xz/DX, rd.y);
      d.xy = mix(d.xy, vec2(1e-6), lessThan(abs(d.xy), vec2(1e-6)));
      vec2 inv = 1.0/d.xy, ahead = step(0.0, d.xy); float eps = 2e-3/length(d.xy); int L = 3;
      for (int i = 0; i < 256; i++){
        if (t > tmax) return -1.0; if (i >= steps) return t;
        float s = float(1 << L); vec2 p = o.xy + d.xy*t; ivec2 c = ivec2(floor(p/s));
        vec2 e = ((vec2(c) + ahead)*s - o.xy)*inv; float t1 = max(min(e.x, e.y), t), y0 = o.z + d.z*t, y1 = o.z + d.z*t1;      // the ray inside this cell
        if (L > 0){
          float top = texelFetch(uTall, c & ((GRID >> L) - 1), L - 1).r;
          if (min(y0, y1) > top){ t = t1 + eps; L = min(L + 1, ${LEVELS}); }
          else { if (y0 > top) t = (top - o.z)/d.z; if (s*DX < t*px) return t; L--; }
        } else {
          ivec2 m = ivec2(GRID - 1); vec2 f = p - vec2(c); float low = lowered(vec2(c)*DX), a = texelFetch(uH, c & m, 0).r*low;
          float b = texelFetch(uH, (c + ivec2(1, 0)) & m, 0).r*low - a, g = texelFetch(uH, (c + ivec2(0, 1)) & m, 0).r*low - a,
            k = texelFetch(uH, (c + 1) & m, 0).r*low - a - b - g;
          float A = -k*d.x*d.y, B = d.z - b*d.x - g*d.y - k*(f.x*d.y + f.y*d.x), C = y0 - a - b*f.x - g*f.y - k*f.x*f.y, D = B*B - 4.0*A*C;
          if (C <= 0.0) return t;
          if (D >= 0.0){
            float q = -0.5*(B + (B < 0.0 ? -1.0 : 1.0)*sqrt(D)), u = C/q, v = A == 0.0 ? u : q/A, w = min(u < 0.0 ? 1e9 : u, v < 0.0 ? 1e9 : v);
            if (w <= t1 - t) return t + w > tmax ? -1.0 : t + w; }
          t = t1 + eps; L = 1;
        }
      }
      return -1.0;
    }`;

  const P = {};
  // Height and slope on the simulation's grid: a Catmull-Rom blend of four frames of history, or a glide from what is shown to what is wanted.
  P.keys = E.shader('land.keys', `
    in vec2 uv; out vec4 o; uniform sampler2DArray uKeys; uniform sampler2D uPrev; uniform ivec4 uK; uniform vec4 uW; uniform float uFollow;
    float key(ivec2 p, int k){ return dot(texelFetch(uKeys, ivec3(p, k), 0).rg, vec2(25.5, 6528.0)) - 500.0; }             // two bytes, 10 cm
    float h(ivec2 p){ p &= 511; return dot(uW, vec4(key(p, uK.x), key(p, uK.y), key(p, uK.z), key(p, uK.w))); }
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy); vec2 g = vec2(h(p + ivec2(1, 0)) - h(p - ivec2(1, 0)), h(p + ivec2(0, 1)) - h(p - ivec2(0, 1)))/100.0;
      o = vec4(mix(texelFetch(uPrev, p, 0).rg, vec2(h(p), length(g)), uFollow), 0, 1);
    }`);
  // Rivers are drawn as ribbons that carry (signed distance from the centre line, half-width, distance along the river, water level above the smooth ground).
  // Steep reaches have no level bed: their water level is far below ground, where it is ignored. uRoom: how far a ribbon reaches to either side, in half-widths
  // of its river; on the young land it holds a whole belt of channels.
  P.rivers = E.program('land.rivers', `
    layout(location=0) in vec4 line; layout(location=1) in vec4 flow; layout(location=2) in vec2 area;
    uniform vec2 uShift; uniform float uGrow, uRoom; out vec2 pos; flat out vec4 seg, prof; flat out vec2 wide;
    void main(){
      const float size = ${SIZE}.0; vec2 a = line.xy, b = line.zw, m = 0.5*(a + b)/size, s = uShift*(1.0 - 2.0*step(0.5, fract(m))) - floor(m);
      a += s*size; b += s*size;
      wide = 2.0*sqrt(area)*uGrow; float w = max(wide.x, wide.y), r = uRoom*w + 60.0, over = mix(4.0*w + 60.0, r, 0.2);  // rivers bend gently: wide ribbons
      vec2 d = normalize(b - a + 1e-4), c = vec2(gl_VertexID & 1, gl_VertexID >> 1)*2.0 - 1.0;                           // close up with short ends
      pos = (c.x < 0.0 ? a : b) + d*c.x*over + vec2(-d.y, d.x)*c.y*r; seg = vec4(a, b); prof = flow; gl_Position = vec4(pos/size*2.0 - 1.0, 0, 1);
    }`, `
    in vec2 pos; flat in vec4 seg, prof; flat in vec2 wide; out vec4 o; uniform sampler2D uNow; uniform float uRank, uRoom;
    void main(){
      vec2 d = seg.zw - seg.xy, q = pos - seg.xy; float t = clamp(dot(q, d)/max(dot(d, d), 1e-4), 0.0, 1.0), n = length(q - d*t), w = mix(wide.x, wide.y, t),
        r = uRoom*w + 60.0;
      if (n > r) discard;
      gl_FragDepth = mix(uRank, 1.0, n/(n + 4.0*w + 60.0)); bool steep = prof.x - prof.y > 0.05*(prof.z - prof.w);
      float level = steep ? -1e3 : mix(prof.x, prof.y, t) - textureLod(uNow, pos/${SIZE}.0, 0.0).r;
      o = vec4(d.x*q.y - d.y*q.x < 0.0 ? -n : n, w*smoothstep(r, r - 30.0, n), mix(prof.z, prof.w, t), level);
    }`);
  // Lakes on the young land: metres of water, negative on dry ground, between two frames of the history. They go where the rivers had their level, once the
  // ground has been drawn with it.
  P.lakes = E.shader('land.lakes', `in vec2 uv; out vec4 o; uniform sampler2D uLakes; uniform vec2 uShare;
    void main(){ o = vec4(0, 0, 0, uShare.x < 0.0 ? -10.0 : dot(textureLod(uLakes, uv, 0.0).rg*255.0 - 128.0, uShare)/12.0); }`);
  // Full-resolution ground: the smooth interpolated history plus the finely carved relief, which grows in step with the slopes.
  const smoothed = `
    #include <land>
    in vec2 uv; out vec4 o; uniform sampler2D uNow, uDetail, uRaw; uniform float uCarved, uBlend; uniform int uRow;
    vec4 cubic(float a){ float b = 1.0 - a; return vec4(b*b*b, 3.0*a*a*a - 6.0*a*a + 4.0, 3.0*b*b*b - 6.0*b*b + 4.0, a*a*a)/6.0; }
    vec2 smoothed(vec2 p){
      vec2 g = p*512.0 - 0.5, s = vec2(0); ivec2 i = ivec2(floor(g)); vec4 wx = cubic(fract(g.x)), wy = cubic(fract(g.y));
      for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) s += wx[x]*wy[y]*texelFetch(uNow, (i + ivec2(x - 1, y - 1)) & 511, 0).rg;
      return s;
    }`;
  P.extract = E.shader('land.extract', smoothed + `
    void main(){                                                                             // for a strip of the map, from uRow upwards
      vec2 b = smoothed(gl_FragCoord.xy/float(GRID)); o = vec4(texelFetch(uRaw, ivec2(gl_FragCoord.xy) - ivec2(0, uRow), 0).r - b.x, b.y, 0, uBlend); }`);
  P.height = E.shader('land.height', smoothed + `
    void main(){
      vec2 b = smoothed(uv), d = texelFetch(uDetail, ivec2(gl_FragCoord.xy), 0).rg; float h = b.x + uCarved*d.x*min((b.y + 0.02)/(d.y + 0.02), 1.2);
      vec4 f = flow(uv*SIZE);
      if (f.y > 0.0){                                                                        // rivers run level between low banks
        vec2 g = uv*1024.0 - 0.5, t = fract(g); float n = abs(f.x), level = 0.04*max(n - f.y, 0.0);
        for (int k = 0; k < 4; k++){
          ivec2 a = ivec2(k & 1, k >> 1), q = ivec2(floor(g)) + a; vec2 w = mix(1.0 - t, t, vec2(a));
          level += w.x*w.y*(texelFetch(uFlow, q & 1023, 0).w + textureLod(uNow, (vec2(q) + 0.5)/1024.0, 0.0).r); }
        h = mix(h, level, (1.0 - smoothstep(f.y*1.6 + 6.0, f.y*3.2 + 40.0, n))*smoothstep(2.5, 6.0, f.y)*smoothstep(16.0, 6.0, abs(level - h)));
      }
      o = vec4(h, 0, 0, 1);
    }`);
  // The pyramid of maxima. Its first level covers 3 × 3 heights, because the ground of a cell hangs between its four corners.
  P.tall0 = E.shader('land.tall0', `in vec2 uv; out vec4 o; uniform sampler2D src;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy)*2; float m = -1e9;
      for (int y = 0; y < 3; y++) for (int x = 0; x < 3; x++) m = max(m, texelFetch(src, (p + ivec2(x, y)) & ${GRID - 1}, 0).r);
      o = vec4(m, 0, 0, 1); }`);
  P.tall = E.shader('land.tall', `in vec2 uv; out vec4 o; uniform sampler2D src;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy)*2;
      o = vec4(max(max(texelFetch(src, p, 0).r, texelFetch(src, p + ivec2(1, 0), 0).r), max(texelFetch(src, p + ivec2(0, 1), 0).r,
        texelFetch(src, p + 1, 0).r)), 0, 0, 1); }`);
  // Terrain shadows in log₄ N passes: after k passes S(x) is the highest shadow cast on x by anything within 4ᵏ steps towards the Sun.
  // Two copies, for the upper and lower limb of the Sun's disc, give the true penumbra.
  P.spread = E.shader('land.spread', `in vec2 uv; out vec4 o; uniform sampler2D uH; void main(){ o = vec4(textureLod(uH, uv, 0.0).rr, 0, 1); }`);
  P.sweep = E.shader('land.sweep', `in vec2 uv; out vec4 o; uniform sampler2D src; uniform vec2 shift, drop;
    void main(){
      vec2 m = vec2(-1e9);   // each pass looks for something higher at 4 places towards the sun
      for (int k = 0; k < 4; k++)
        m = max(m, textureLod(src, uv + float(k)*shift, 0.0).rg - float(k)*drop);
      o = vec4(m, 0, 1); }`);
  P.shade = E.shader('land.shade', `in vec2 uv; out vec4 o; uniform sampler2D src, uH, uPile; uniform vec2 uSunk;
    void main(){ float h = textureLod(uH, uv, 0.0).r; vec2 r = textureLod(uPile, uv, 0.0).rg;
      o = vec4(h, max(textureLod(src, uv, 0.0).rg - h, 0.0), r.x - uSunk.x*r.y - uSunk.y); }`);
  P.light = E.shader('land.light', `
    #include <land>
    in vec2 uv; out vec4 o;
    void main(){
      float y = (uv.x - 0.0078)*6502.0; vec3 T = sunTransmittance(vec3(0, ATM_RG + SHORE + y*1e-3, 0), uSun);
      o = vec4(SUN*T*exp(-uHaze*vec3(0.7, 1.0, 1.6)*900.0*exp(-y/900.0)/max(uSun.y, 0.05)), 1);
    }`);
  P.sky = E.shader('land.sky', `
    #include <land>
    in vec2 uv; out vec4 o;
    void main(){
      float a = uv.x*TAU, v = uv.y*2.0 - 1.0, e = sign(v)*v*v*0.5*PI, y = 1200.0;
      vec3 rd = vec3(cos(e)*cos(a), sin(e), cos(e)*sin(a)), T, ro = vec3(0, ATM_RG + SHORE + y*0.001, 0);
      vec2 g = raySphere(ro, rd, ATM_RG); vec3 L = SUN*atmosphere(ro, rd, 0.0, g.x > 0.0 && g.x < 1e8 ? g.x : 1e9, uSun, 32, 0.5, T);
      L *= mix(vec3(1), vec3(1.06, 0.94, 0.97), exp(-abs(e)*7.0));
      float c = dot(rd, uSun), k = 1.0 - exp(-uHaze*900.0*exp(-y/900.0)/(abs(rd.y) + 0.05));                                 // the haze layer in front of it
      o = vec4(mix(L, sunAt(y)*(0.75*phaseM(c, 0.76) + 0.25*phaseM(c, 0.2))*0.9 + 0.35*L, k*0.85), 1);
    }`);
  P.dome = E.shader('land.dome', `
    #include <land>
    in vec2 uv; out vec4 o;
    void main(){
      vec3 s = vec3(0); for (int k = 0; k < 64; k++){ vec3 d = onSphere(vec2((float(k) + 0.5)/64.0, fract(float(k)*0.61803399))); d.y = abs(d.y); s += sky(d); }
      o = vec4(s/64.0, 1); }`);
  // Light from the sky and from sunlit slopes opposite: 12 horizons, with three bands of sky above each and the visible ground below.
  // Four turns share the work; each adds three horizons.
  P.ambient = E.shader('land.ambient', `
    #include <land>
    in vec2 uv; out vec4 o; uniform sampler2D uLit; uniform float uTurn;
    void main(){
      vec2 p = uv*SIZE; float h = height(p); vec3 n = relief(p, 60.0).xyz, E = vec3(0); float open = 0.0;
      for (int a = 0; a < 3; a++){
        float phi = (float(a)*4.0 + uTurn + 0.5)/12.0*TAU, top = 0.0, s = 60.0; vec2 d = vec2(cos(phi), sin(phi)), at = p;
        for (int k = 0; k < 9; k++){
          vec2 q = p + d*s; float z = height(q), r = (z - h - 4.0)/s; if (r > top){ top = r; at = q; }
          // The lake: it mirrors the sky up from below, the more the flatter the view.
          if (z < 0.0 && h > 0.0){
            float dip = atan(h/s), width = dip - atan(h/(1.7*s)); vec3 w = vec3(cos(dip)*d.x, sin(dip), cos(dip)*d.y);
            E += sky(w)*(0.02 + 0.98*pow(1.0 - w.y, 5.0))*max(dot(n, vec3(w.x, -w.y, w.z)), 0.0)*cos(dip)*width*TAU/12.0; }
          s *= 1.7; }
        float el = atan(top); open += 1.0 - sin(el);
        for (int b = 0; b < 3; b++){
          float t = 0.12 + 0.46*float(b), vis = smoothstep(-0.14, 0.14, t - el); vec3 w = vec3(cos(t)*d.x, sin(t), cos(t)*d.y);
          E += vis*sky(w)*max(dot(n, w), 0.0)*cos(t)*0.46*TAU/12.0; }
        float t = el*0.5; vec3 w = vec3(cos(t)*d.x, sin(t), cos(t)*d.y);
        if (el > 0.02) E += textureLod(uLit, at/SIZE, 0.0).rgb*max(dot(n, w), 0.0)*cos(t)*el*TAU/12.0;
      }
      // Light that bounced more than once; under the storm also off the cloud.
      o = vec4(mix(E, vec3(luma(E)), 0.35)*(1.6 + 2.2*uGloom), open/12.0);
    }`);
  // Noise that repeats: one flat tile for the ground and the water, one block for fog, rain and cloud.
  const tiling = `
    #include <common>
    float vn(vec2 x, int p, int s){
      ivec2 i = ivec2(floor(x)); vec2 f = fract(x); f = f*f*f*(f*(f*6.0 - 15.0) + 10.0); ivec2 a = i % p, b = (i + 1) % p;
      return mix(mix(hash1(ivec3(a, s)), hash1(ivec3(b.x, a.y, s)), f.x), mix(hash1(ivec3(a.x, b.y, s)), hash1(ivec3(b, s)), f.x), f.y); }
    float vn(vec3 x, int p, int s){ int z = int(floor(x.z)); float f = fract(x.z);
      return mix(vn(x.xy, p, s + 31*(z % p)), vn(x.xy, p, s + 31*((z + 1) % p)), f*f*(3.0 - 2.0*f)); }
    float cells(vec3 x, int p, int s){
      ivec3 i = ivec3(floor(x)); vec3 f = fract(x); float d = 1.0;
      for (int c = -1; c <= 1; c++) for (int b = -1; b <= 1; b++) for (int a = -1; a <= 1; a++){
        ivec3 q = (i + ivec3(a, b, c) + p) % p; vec3 r = vec3(a, b, c) - f + hash3(q*7 + s); d = min(d, dot(r, r)); }
      return 1.0 - sqrt(d); }`;
  P.tile = E.shader('land.tile', tiling + `
    in vec2 uv; out vec4 o;
    float fb(int p, int oct, int s){
      float a = 0.5, r = 0.0, n = 0.0;
      for (int k = 0; k < oct; k++){ r += a*vn(uv*float(p), p, s + k); n += a; p *= 2; a *= 0.55; }
      return r/n; }
    void main(){ o = vec4(fb(4, 7, 1), fb(5, 7, 21), fb(16, 5, 41), fb(3, 7, 61)); }`);
  const eight = f => [0, 1, 2, 3, 4, 5, 6, 7].map(f).join(' ');
  P.mist = E.shader('land.mist', tiling + `
    in vec2 uv; ${eight(i => `layout(location=${i}) out vec4 o${i};`)} uniform int uFirst;
    vec4 at(int k){
      vec3 p = vec3(uv, (float(uFirst + k) + 0.5)/64.0); float c = cells(p*4.0, 4, 3)*0.55 + cells(p*8.0, 8, 5)*0.3 + cells(p*16.0, 16, 7)*0.15;
      float v = vn(p*4.0, 4, 11)*0.5 + vn(p*8.0, 8, 13)*0.3 + vn(p*16.0, 16, 17)*0.2;
      return vec4(mix(c, v, 0.45), cells(p*12.0, 12, 19)*0.6 + cells(p*24.0, 24, 23)*0.4, 0, 1); }
    void main(){ ${eight(i => `o${i} = at(${i});`)} }`);

  /* ── shaders: the ground ───────────────────────────────────────────────── */
  const CELLS = 88 * 32;                                               // tree sites across the domain, one every 9.1 m
  E.glsl['land-ground'] = `
    const float GAP = SIZE/${CELLS}.0; uniform float uSnow, uTrees; uniform sampler2D uBeds;  // uBeds: hardness of the rock by depth, as the simulation had it
    float peaks(){ return smoothstep(1100.0, 2200.0, uPeak); }                              // only mountains feed their rivers with gravel and rock flour
    // Streams on flat ground wind more tightly than the map of the rivers can hold.
    vec4 winding(vec4 f, float ny){
      float w = 70.0*smoothstep(0.984, 0.996, ny)*smoothstep(8.0, 5.0, f.y); if (f.y == 0.0 || w == 0.0) return f;
      float a = textureLod(uTile, vec2(f.z/640.0, 0.7), 2.0).g - 0.5, b = textureLod(uTile, vec2((f.z + 8.0)/640.0, 0.7), 2.0).g - 0.5;
      f.x = (f.x + w*a)/sqrt(1.0 + sq(w*(b - a)/8.0)); return f;
    }
    // How densely trees grow: below the tree line, off cliffs and wet ground, out of avalanche chutes, with clearings; and in groves along rivers.
    float forest(vec2 p, float y, float ny, float hollow, vec4 f){
      float grown = smoothstep(1100.0, 2600.0, uPeak); if (grown == 0.0) return 0.0;         // woods come as the mountains rise
      vec4 a = tile(p, 3100.0, 40.0), b = tile(p, 700.0, 20.0); float line = 1180.0 + 700.0*(a.r - 0.5) + 260.0*(b.g - 0.5), n = abs(f.x);
      float wood = grown*0.86*smoothstep(line + 90.0, line - 160.0, y)*smoothstep(4.0, 12.0, y)*smoothstep(0.62, 0.74, ny);
      wood *= smoothstep(0.38, 0.52, a.a + 0.35*(b.r - 0.5) + 0.5*(1.0 - ny))*(1.0 - smoothstep(0.5, 1.1, hollow)*smoothstep(500.0, 1000.0, y));
      if (f.y == 0.0) return wood;
      float grove = 0.55*grown*smoothstep(0.46, 0.60, b.g)*smoothstep(4.0*f.y + 50.0, 2.6*f.y + 20.0, n)*smoothstep(0.8, 2.0, y);
      // Small streams run under the trees.
      return max(wood, grove)*mix(1.0, smoothstep(2.6*f.y + 4.0, 2.6*f.y + 14.0, n), smoothstep(1.5, 3.5, f.y));
    }
    // Share of larches, gold in autumn, in the stands below the tree line; none within 300 m of the slope that passes on the right at 22 s.
    float larch(vec2 p, float y){ return 0.75*smoothstep(0.47, 0.60, tile(p, 1900.0, 20.0).g)*smoothstep(80.0, 500.0, y)
      *smoothstep(300.0, 900.0, distance(p, vec2(12000, 19000))); }
    // Site of a tree: (offset within its cell, size, chance). Old stands are taller than young ones.
    vec4 site(ivec2 c){ c = (c + ${CELLS * 4}) % ${CELLS}; return hash4(uint(c.x) + ${CELLS}u*uint(c.y)); }
    float tallness(vec2 p, float r){ return mix(7.0, 19.0, r*r)*(0.7 + 1.0*tile(p, 430.0, 8.0).g); }
    // The canopy from afar: crown of the tallest tree above p. (outward direction, height above the ground)
    vec3 crown(vec2 p, float density){
      ivec2 i = ivec2(floor(p/GAP)); vec3 best = vec3(0);
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){
        ivec2 c = i + ivec2(x, y); vec4 r = site(c); if (r.w > density) continue;
        vec2 d = p - (vec2(c) + 0.05 + 0.9*r.xy)*GAP; float h = mix(9.0, 24.0, r.z*r.z) - 2.6*length(d); if (h > best.z) best = vec3(d, h); }
      return best;
    }
    // Rills: gullies too fine for the simulation. Gabor noise with random phases (Lagae & Drettakis 2011): kernels lie scattered over the ground, each with a wave
    // of its own phase, and here every wave runs across the slope, so that the furrows run downhill (an idea of John 2018). p in wavelengths.
    // (height, about -1..1, and the gradient of the waves, divided by TAU)
    vec3 rills(vec2 p, vec2 across){
      const float CELL = 1.25; vec2 q = p/CELL, wave = vec2(0); ivec2 home = ivec2(floor(q)); float power = 1e-3;
      for (int k = 0; k < 9; k++){
        ivec2 cell = home + ivec2(k % 3, k/3) - 1; vec3 r = hash3(ivec3(cell, 0)); vec2 d = q - vec2(cell) - 0.2 - 0.6*r.xy;
        float window = sq(max(1.0 - dot(d, d)/1.44, 0.0)), phase = TAU*(CELL*dot(d, across) + r.z);
        wave += window*vec2(cos(phase), sin(phase)); power += window*window; }
      return 0.72*vec3(wave.x, -wave.y*across)/sqrt(power);
    }
    // normal, colour; share of the sky, of water, of trees, of the Sun; wide river?
    struct Ground { vec3 n, col; float open, wet, wood, sun, wide, mist; };
    float coarse(vec2 p){ return textureLod(uShade, p/SIZE, 0.0).x; }                       // height of the ground, every 25 m
    // The new-born land, soaked by the rain: stony crests, black sand in the hollows, a breath of moss along the streams. Lakes stand where they were computed,
    // pools lie between them, and rivers part and meet round bars over wide flats. g: normal and curvature, f: the river, foot: width of the pixel across it.
    // (colour, share of water)
    vec4 moor(vec2 p, float y, float px, vec4 g, vec4 f, float foot, float grit, float rib, out float mist){
      const mat2 TURN = mat2(0.83, 0.56, -0.56, 0.83); vec2 q = TURN*p; q += 500.0*(tile(q, 7300.0, px).gr - 0.5);                // turned and bent: no lattice
      vec4 a = tile(q, 4100.0, px), b = tile(q.yx, 1130.0, px); const vec2 e = vec2(150, 0); float dry = peaks();                 // dry: it all shrinks as the
      float hollow = (coarse(p + e) + coarse(p - e) + coarse(p + e.yx) + coarse(p - e.yx) - 4.0*coarse(p))/e.x;                   // mountains rise
      float even = smoothstep(0.950, 0.990, g.y), n = abs(f.x), water = 0.0, bed = 0.0, vein = 0.0;
      if (f.y > 0.0){
        vec4 k = textureLod(uTile, vec2(f.z/5200.0, 0.3), 3.0); float wide = f.y*mix(0.6, 1.8, smoothstep(0.35, 0.65, k.r));     // both change along the river
        float belt = f.y*mix(14.0, 52.0, smoothstep(0.34, 0.62, k.g))*even*smoothstep(1.6, 4.0, f.y)*(1.0 - dry) + 1.0, fall = 1.0 - sq(n/belt);
        bed = smoothstep(0.0, 0.5, fall + 0.8*(b.g - 0.5))*smoothstep(15.0, 60.0, belt);
        water = (1.0 - smoothstep(-0.5*foot, 0.5*foot + 1.0, n - max(wide, 0.5*foot)))*min(1.0, 2.0*wide/foot)*smoothstep(0.6, 2.2, f.y + 1.6*(b.b - 0.5));
        if (bed > 0.0){                                                                      // its channels: the middle of a noise drawn out along the river
          vec2 c = vec2(f.z, f.x) + 90.0*(b.rg - 0.5);
          float x = abs(tile(c*vec2(0.20, 1.0), 900.0, foot).g - 0.5), z = abs(tile(c.yx*vec2(1.0, 0.16) + 200.0, 520.0, foot).r - 0.5);
          water = max(water, bed*smoothstep(0.012 + 0.002*foot, 0.0, min(x - 0.055*fall, z - 0.035*fall))); }
        vein = sq(max(1.0 - n/(45.0*f.y + 60.0), 0.0))*smoothstep(0.35, 0.65, b.a + 0.4*hollow); }
      float still = f.w + 2.0*(b.g - 0.5) + 1.2*grit, soak = max(max(smoothstep(-0.10, 0.22, hollow + 0.5*(b.r - 0.5)), bed), smoothstep(-6.0, 0.0, still));
      float pit = tile(q, 1900.0, px).g + 0.9*(a.r - 0.5) + 0.10*clamp(hollow, -0.5, 0.5) - 0.78 - 0.3*dry; soak = max(soak, even*smoothstep(-0.08, 0.0, pit));
      water = max(water, max(smoothstep(0.0, 0.35, still), even*smoothstep(0.0, 0.012 + 0.0006*px, pit)));
      vec3 stony = vec3(0.066, 0.056, 0.045), peat = vec3(0.037, 0.030, 0.022), sand = vec3(0.021, 0.021, 0.022), moss = vec3(0.043, 0.045, 0.023);
      vec3 col = mix(mix(stony, peat, smoothstep(-0.16, 0.06, hollow + 0.35*(a.g - 0.5) + 0.2*grit)), sand, soak); col = mix(col, moss, 0.6*vein*(1.0 - bed));
      col = mix(col, vec3(0.120, 0.106, 0.047), 0.8*smoothstep(0.0, 0.8, dry));              // the first grass
      // A little mist where the ground lies lower than the crests within a few hundred metres.
      float deep = textureLod(uTall, p/SIZE, 5.0).r - y + 70.0*(b.a - 0.5) + 40.0*(a.g - 0.5), wisp = tile(vec2(q.x, 2.0*q.y) + 0.05*uWind, 5300.0, px).a;
      mist = uGloom*0.28*smoothstep(15.0, 80.0, deep)*smoothstep(0.42, 0.66, wisp);
      return vec4(col*(0.70 + 0.6*b.r)*mix(0.72, 1.28, smoothstep(0.36, 0.64, b.b))*(1.0 + 0.9*grit + 0.45*rib), max(water, 0.14*soak));     // b.b: hummocks
    }
    // Wet stones lie along every shore. In the shade fine relief still shows: the sky is brightest on the side of the Sun.
    Ground finished(Ground G, vec4 g, float y, float rib){
      G.col *= mix(0.45, 1.0, smoothstep(0.0, 0.7, y));
      G.open *= (1.0 + 0.35*rib)*max(0.3, 1.0 + 0.8*dot(G.n.xz - g.xz, normalize(uSun.xz))); return G; }
    Ground ground(vec2 p, float px){
      vec4 g = relief(p, max(DX, px)); float y = height(p), s = g.y, near = smoothstep(1.8, 0.5, px), old = peaks();
      vec4 b = tile(p, 610.0, px), d = near > 0.0 ? tile(p.yx, 17.0, px) : vec4(0.5);
      if (old > 0.0 && old < 1.0) old = saturate((1.35*old - smoothstep(0.3, 0.7, 0.8*tile(p, 2900.0, px).r + 0.2*b.r))/0.35);     // grass spreads in patches
      vec2 w = p + 90.0*(b.gr - 0.5); vec4 c = tile(w, 97.0, px);                            // bent, so that the small tile does not show
      vec2 rise = -g.xz/s; float rib = 0.0, rough = smoothstep(0.985, 0.80, s), wave = 64.0, bend = mix(0.20, 0.64, smoothstep(0.35, 0.65, b.a));
      for (int k = 0; k < 3 && rough > 0.0 && px*2.5 < wave; k++, wave *= 0.46){             // each finer set bends into the furrows of the last
        vec3 r = rills(p/wave, vec2(-rise.y, rise.x)/max(length(rise), 0.7))*rough*smoothstep(2.5, 5.0, wave/px); rib += r.x*(0.6 - 0.12*float(k));
        rise += bend*r.yz; }
      vec3 rilled = normalize(vec3(-rise.x, 1, -rise.y)), stones = vec3(0);
      float grit = (c.r - 0.5)*0.55 + (c.b - 0.5)*0.55 + (d.r - 0.5)*0.35, steep = smoothstep(0.80, 0.62, s);
      float flood = smoothstep(0.975, 0.993, s)*smoothstep(90.0, 40.0, y);                   // level ground on the valley floor
      vec3 lumpy = rilled + (0.20 + 0.40*steep)*(1.0 - 0.7*flood)*vec3(c.b - 0.5, 0, c.g - 0.5)*1.3; vec2 up = normalize(uSun.xz)*max(2.2, 2.0*px);
      Ground G = Ground(g.xyz, vec3(0), 1.0 + near*1.2*(d.b - 0.5), 0.0, 0.0, 1.0, 1.0, 0.0);
      // Nearby, the finest noise is also a height: every stone has a lit and a shaded side.
      if (px < 8.0){
        vec2 e = vec2(max(0.2, px), 0), dc = vec2(tile(w + e.xy, 97.0, px).b, tile(w + e.yx, 97.0, px).b) - c.b, dd = vec2(0);
        if (near > 0.0) dd = vec2(tile((p + e.xy).yx, 17.0, px).b, tile((p + e.yx).yx, 17.0, px).b) - d.b;
        float bare = smoothstep(8.0, 2.5, px)*(1.0 - 0.8*flood)*mix(1.0, 2.0, steep); stones = vec3(1, 0, 1)*(1.7*dc.xxy + 0.45*near*dd.xxy)*bare/e.x;
        G.sun = 1.0 - 0.7*min(bare, 1.0)*smoothstep(0.0, 0.5, (tile(w + up, 97.0, px).b - c.b)*1.7*bare - 0.3*length(up)*uSun.y); }
      // Width of the pixel across the river.
      vec2 across; vec4 f = winding(flow(p, across), s); float foot = px*sqrt(1.0 + sq(dot(across, slant)));
      Ground Y = G;                                                                          // the new-born land, before there are mountains
      if (old < 1.0){
        vec4 m = moor(p, y, px, g, f, foot, grit, rib, Y.mist); Y.col = m.rgb; Y.wet = m.a; Y.wide = 0.0; Y.n = normalize(normalize(lumpy) - stones);
        if (old == 0.0) return finished(Y, g, y, rib); }
      vec4 a = tile(p, 2900.0, px); float wob = (a.r - 0.5)*420.0 + (b.g - 0.5)*200.0 + (c.r - 0.5)*50.0;
      // rock: the very layers that the rivers met. Hard ones are pale and stand out as ledges on steep faces, because they wore down more slowly.
      float bed = (y + textureLod(uShade, p/SIZE, 0.0).a + 3.0*grit)*0.7/1024.0;
      float l0 = textureLod(uBeds, vec2(bed, 0.5), 5.0).r, l1 = textureLod(uBeds, vec2(bed, 0.5), max(0.0, log2(px*0.7))).r;
      vec3 rock = mix(vec3(0.17, 0.15, 0.14), vec3(0.34, 0.285, 0.23), smoothstep(0.35, 0.65, l0))*(0.70 + 0.65*l1)*(0.8 + 0.4*b.r)
        *(1.0 + 1.1*grit + 1.6*(d.b - 0.5) + 0.35*rib);
      vec3 scree = vec3(0.22, 0.19, 0.163)*(1.0 + 1.5*grit + 2.4*(d.b - 0.5) + 0.3*rib);
      // Bleached high up.
      vec3 green = vec3(0.104, 0.107, 0.042), straw = mix(vec3(0.215, 0.165, 0.074), vec3(0.190, 0.158, 0.110), smoothstep(700.0, 1500.0, y + wob));
      float dry = smoothstep(-0.25, 0.25, (y + wob - 780.0 - 250.0*clamp(g.w, -1.0, 1.0))/1500.0 + 0.9*grit + 0.5*(b.g - 0.5));
      vec3 grass = mix(green, straw, dry)*(0.75 + 0.5*b.r + 1.1*(c.b - 0.5) + 0.9*(d.b - 0.5));
      // meadows on the valley floor: hay and sedge, and old channels in which water has stayed here and there
      float trace = abs(tile(p, 1500.0, px).g - 0.5);
      float hay = smoothstep(-0.10, 0.10, b.a - 0.5 + 0.5*grit + 0.9*(c.a - 0.5) - 6.0*max(0.03 - trace, 0.0));
      grass = mix(grass, mix(vec3(0.090, 0.098, 0.034), vec3(0.225, 0.180, 0.082), hay), flood*0.8)*(1.0 + flood*(1.6*(c.r - 0.5) + 0.8*(b.g - 0.5)));
      grass *= 1.0 - 0.55*flood*smoothstep(0.012, 0.004, trace);
      G.n = normalize(normalize(lumpy + steep*vec3(0, (l1 - 0.5)*0.9, 0)) - stones);
      // shrubs grow where the finest noise tops a threshold: lower in patches, higher towards the summits and on the valley floor
      float shrub = 0.0, scrub = mix(0.71, 0.585, smoothstep(0.40, 0.60, b.g + 0.5*(a.b - 0.5))) + 0.25*smoothstep(900.0, 1700.0, y + wob) + 0.06*flood;
      if (px < 4.0){
        float shown = smoothstep(4.0, 2.0, px), soft = 0.03 + 0.04*px, clump = 0.35*(c.b - 0.5) - scrub; vec2 v = w + 9.0*(c.rg - 0.5);
        shrub = shown*smoothstep(-soft, soft, tile(v, 29.0, px).b + clump);
        G.sun *= 1.0 - 0.6*shown*(1.0 - shrub)*smoothstep(-soft, soft, tile(v + 0.3*up, 29.0, px).b + clump); }
      // stones stand out of the scree and the turf; where they are too small to see, the edge between the two widens instead
      float stone = 0.8*(c.b - 0.5) + 0.9*(d.b - 0.5) + 0.5*(c.r - 0.5), edge = mix(0.10, 0.42, smoothstep(0.4, 4.0, px));
      vec3 col = mix(rock, scree, smoothstep(-edge, edge, (s - 0.768)*4.0 + (b.r - 0.5)*0.6 + 0.2*g.w - stone - 0.4*rib));
      float turf = smoothstep(-edge, edge, (s - 0.752)*4.0 + (b.g - 0.5)*0.6 + 0.25*g.w - 1.3*stone + 0.4*rib)
        *smoothstep(-0.2, 0.2, (1775.0 - y - wob)/500.0 + grit);
      col = mix(mix(col, grass, turf), vec3(0.040, 0.050, 0.020)*(0.6 + 0.8*b.r), 0.9*shrub);
      col *= 1.0 - 0.35*uGloom;                                                              // everything is soaked while it rains
      // woods: dark litter under single trees, then a canopy of crowns where trees are too small to draw. Seen from high above it closes sooner, or crowns
      // look like gravel.
      float wood = G.wood = forest(p, y, s, g.w, f), far = wood*smoothstep(0.8, 1.0, px/uTrees), above = smoothstep(6.0, 4.0, length(slant));
      float fine = smoothstep(mix(7.0, 5.2, above), mix(2.5, 1.6, above), px);
      col = mix(col, vec3(0.058, 0.049, 0.026)*(1.0 + grit), wood*0.75); G.open *= 1.0 - 0.25*wood;
      if (far > 0.0){
        vec3 k = fine > 0.0 ? crown(p, wood) : vec3(0); float lit = smoothstep(4.0, 18.0, k.z);
        G.n = normalize(mix(G.n, normalize(g.xyz*0.7 + vec3(k.x, 0, k.y)*0.55*fine), far));
        col = mix(col, mix(vec3(0.034, 0.048, 0.020), vec3(0.125, 0.082, 0.018), larch(p, y))*(0.75 + 0.6*c.g)*mix(0.8, 0.35 + 0.9*lit, fine), far);
        G.open = mix(G.open, mix(0.75, 0.35 + 0.65*lit, fine), far); }
      // snow: lower in hollows and on slopes that face away from the Sun, none on cliffs
      float line = uSnow - wob*0.8 - 170.0*clamp(g.w, -1.0, 1.0) + 420.0*dot(g.xz, normalize(uSun.xz)) + 220.0*rib;
      float drift = tile(mat2(0.8, 0.6, -0.15, 0.2)*p, 420.0, px).g - 0.5;                    // blown into long tongues, thin at the edges
      float white = smoothstep(-0.09, 0.12, (y - line)/1000.0 + 0.09*grit + 0.24*drift + 0.16*(b.b - 0.5) + 0.12*(b.a - 0.5))
        *smoothstep(0.52, 0.66, s + 0.12*grit + (l1 - 0.5)*0.16 - 0.10*rib);
      // It fills the furrows.
      G.col = mix(col, vec3(0.80, 0.82, 0.86), white); G.n = normalize(mix(G.n, mix(g.xyz, rilled, 0.25), white*0.85)); G.open = mix(G.open, 1.0, white);
      // gravel: a narrow beach round the lake, and river beds with braided channels; small streams are just water
      vec3 gravel = vec3(0.30, 0.28, 0.25)*(1.0 + 0.8*grit + 0.6*(d.b - 0.5));
      float ashore = y*s/max(length(g.xz), 1e-3);                                            // metres from the water's edge
      G.col = mix(G.col, gravel, smoothstep(10.0, 4.0, ashore + 40.0*grit)*smoothstep(6.0, 2.0, y)*0.8);
      if (f.y > 0.0){
        float belt = 2.4*f.y, n = f.x, big = smoothstep(5.0, 11.0, f.y)*old; G.wide = big;
        float e = abs(n) - max(f.y*(1.0 - 0.45*big), 0.5*foot) + (b.b - 0.5)*f.y*0.9 + grit*3.0;
        for (int k = 0; k < 2; k++){
          vec4 w = textureLod(uTile, vec2(f.z/(38.0*f.y) + float(k)*0.37, 0.21 + 0.4*float(k)), 4.0);
          e = min(e, abs(n - clamp(5.6*(w.r - 0.5), -0.75, 0.75)*belt) - f.y*(0.15 + 0.7*w.g)*big + (1.0 - big)*99.0); }
        G.col = mix(G.col, gravel, smoothstep(belt + 3.0, belt - 3.0, abs(n) + 8.0*grit)*big*(1.0 - white));
        float open = mix(mix(1.0, smoothstep(0.80, 0.94, s), old)*(1.0 - 0.9*wood), 1.0, big);              // streams hide between boulders and trees
        G.wet = max(G.wet, (1.0 - smoothstep(-0.5*foot, 0.5*foot + 0.4, e))*min(1.0, 2.0*f.y/foot)*open);
      }
      float pool = flood*smoothstep(0.5, 0.2, wood)*smoothstep(0.0, 0.003*max(px, 0.7), 0.012 - trace - 0.09*max(0.56 - b.r, 0.0));
      if (f.y > 0.0) pool *= smoothstep(2.4*f.y, 2.4*f.y + 30.0, abs(f.x));
      if (pool > G.wet){ G.wet = pool; G.wide = 0.0; }
      if (old < 1.0) G = Ground(normalize(mix(Y.n, G.n, old)), mix(Y.col, G.col, old), mix(Y.open, G.open, old), mix(Y.wet, G.wet, old), G.wood*old,
        mix(Y.sun, G.sun, old), G.wide*old, Y.mist*(1.0 - old));
      return finished(G, g, y, rib*(1.0 - 0.7*white));
    }
    // Shadows of single trees on the ground around them: follow the sunbeam over the cells and test the cone of each tree near it.
    float trunks(vec2 p, vec3 n, float y, float density){
      vec2 e = normalize(uSun.xz), across = vec2(-e.y, e.x); float climb = uSun.y/length(uSun.xz) + dot(n.xz, e)/n.y, open = 1.0;
      density = max(density, forest(p + e*30.0, y, n.y, 0.0, vec4(0))); if (density <= 0.01 || climb <= 0.0) return 1.0;
      for (int k = 0; k < 20; k++){
        ivec2 c = ivec2(floor((p + e*GAP*(0.3 + 0.9*float(k >> 1)) + across*GAP*(k % 2 == 0 ? 0.3 : -0.3))/GAP)); vec4 r = site(c); if (r.w > density) continue;
        vec2 d = (vec2(c) + 0.05 + 0.9*r.xy)*GAP - p; float x = dot(d, e), tall = tallness(p + d, r.z), up = x*climb, w = 0.3 + 0.012*x;
        if (x < 0.0 || up > tall) continue;
        open = min(open, 1.0 - 0.94*smoothstep(-w, w, (tall - up)*0.19 + 0.3 - abs(dot(d, across)))); }
      return open;
    }
    vec3 lit(vec3 p, Ground G){
      vec3 beam = sunAt(p.y)*sunlight(p, 0.0)*G.sun*max(dot(G.n, uSun), 0.0), rest = textureLod(uAmb, p.xz/SIZE, 0.0).rgb*G.open*(0.55 + 0.45*G.n.y);
      return G.col/PI*(beam + rest); }`;
  P.lit = E.shader('land.lit', `
    #include <finite>
    #include <land>
    #include <land-ground>
    in vec2 uv; out vec4 o;
    void main(){ vec2 q = uv*SIZE; vec3 p = vec3(q.x, height(q), q.y); Ground G = ground(q, 25.0);
      o = vec4(mix(lit(p, G), textureLod(uSky, vec2(0.25, 0.75), 0.0).rgb*0.6, G.wet*0.7), 1);
      if (broken(o.rgb)) o = vec4(0, 0, 0, 1); }`);          // ground and sky light each other, so it would stay for good

  /* ── shaders: the picture ──────────────────────────────────────────────── */
  // What does each pixel see? Distance, and 0 sky, 1 ground, 2 lake, 3 and above tree.
  // A quarter-size pass goes first. On a height field nothing is nearer than what is seen just below it, so its rays tell the full-size ones where to start.
  const look = `
    #include <land>
    #include <land-march>
    #include <camera>
    in vec2 uv; uniform float uPx, uFar; uniform mat4 uVP;
    vec2 seen(vec3 rd, float from, float fine){                                              // fine: smallest detail, in pixels
      float lake = rd.y < 0.0 ? -uEye.y/rd.y : 1e9, enter = uEye.y > uTop ? (uTop - uEye.y)/min(rd.y, -1e-4) : 1.0;
      float leave = rd.y > 0.0 ? (uTop - uEye.y)/rd.y : uFar;
      float t = march(uEye, rd, max(from, enter), min(lake, min(leave, uFar)), fine*uPx, 200);
      return t > 0.0 ? vec2(t, 1) : lake < uFar ? vec2(lake, 2) : vec2(65000, 0);
    }`;
  P.scout = E.shader('land.scout', look + `out vec4 o; void main(){ o = vec4(seen(cameraRay(uv), 1.0, 4.0).x, 0, 0, 1); }`);
  P.first = E.shader('land.first', look + `
    layout(location=0) out vec4 o; layout(location=1) out vec4 g; uniform sampler2D uScout;
    void main(){
      ivec2 c = ivec2(floor(gl_FragCoord.xy*0.25 - 0.5)), hi = textureSize(uScout, 0) - 1;
      float from = c.y < 0 ? 1.0 : 0.99*min(texelFetch(uScout, clamp(c, ivec2(0), hi), 0).r, texelFetch(uScout, clamp(c + ivec2(1, 0), ivec2(0), hi), 0).r);
      vec3 rd = cameraRay(uv); o = vec4(seen(rd, from, 1.5), 0, 1); g = vec4(0);
      vec4 q = uVP*vec4(uEye + rd*o.x, 1); gl_FragDepth = o.y == 0.0 ? 1.0 : clamp(q.z/q.w*0.5 + 0.5, 0.0, 1.0);
    }`);
  // What stands on site c: where, how tall and how wide, how far down the crown the Sun reaches
  // between its neighbours, and of which kind. Nothing if it is not tall.
  E.glsl['land-tree'] = `
    struct Tree { vec3 foot; float tall, wide, sunny, kind; };                               // kind: 3 and a shade of green, or 4 for a golden larch
    Tree tree(ivec2 c){
      vec4 r = site(c); vec2 p = (vec2(c) + 0.05 + 0.9*r.xy)*GAP; Tree T = Tree(vec3(p.x, 0, p.y), 0.0, 0.0, 0.0, 0.0);
      float y = height(p); vec4 g = relief(p, DX); float f = forest(p, y, g.y, g.w, winding(flow(p), g.y)), k = hash1(c); if (r.w > f) return T;
      T.foot.y = y - 0.6; T.tall = tallness(p, r.z)*mix(0.55, 1.0, smoothstep(0.0, 0.5, f)); T.wide = 0.13 + 0.07*r.x;
      T.kind = k < larch(p, y) ? 4.0 : 3.0 + 0.99*fract(k*7.0);
      float sunny = GAP*(uSun.y/length(uSun.xz) + dot(g.xz, normalize(uSun.xz))/g.y)/T.tall;
      T.sunny = clamp(sunny + 0.6*(1.0 - smoothstep(0.1, 0.7, f)), 0.08, 1.2); return T;
    }`;
  // Conifers as upright cards, or upside down as the lake shows them. Blocks of 32 × 32 sites come
  // from the CPU, nearest first; empty sites collapse to nothing.
  P.trees = E.program('land.trees', `
    #include <land>
    #include <land-ground>
    #include <land-tree>
    uniform mat4 uVP; uniform vec3 uEye; uniform ivec2 uBlock[128]; uniform float uReach, uClose, uFlip;
    out vec2 q; out vec3 at; flat out vec4 look; flat out vec3 side;
    void main(){
      int k = gl_InstanceID & 1023; ivec2 c = uBlock[gl_InstanceID >> 10]*32 + ivec2(k & 31, k >> 5); vec4 r = site(c);
      float d = distance((vec2(c) + 0.05 + 0.9*r.xy)*GAP, uEye.xz);
      gl_Position = vec4(2, 2, 2, 1); q = vec2(0); at = vec3(0); look = vec4(0); side = vec3(0);
      if (d > uReach || d < 30.0 || d < uClose*(0.8 + 0.4*r.y)) return;
      Tree T = tree(c); if (T.tall == 0.0) return; T.tall *= smoothstep(uReach, uReach*0.8, d); vec2 e = normalize(uEye.xz - T.foot.xz);
      side = vec3(e.y, 0, -e.x);
      q = vec2(gl_VertexID & 1, gl_VertexID >> 1)*vec2(2, 1) - vec2(1, 0); at = T.foot + side*q.x*(T.tall*T.wide + 0.6) + vec3(0, q.y*T.tall, 0);
      look = vec4(r.x, r.y, T.sunny, T.kind); at.y *= uFlip; gl_Position = uVP*vec4(at, 1);
    }`, `
    #include <common>
    in vec2 q; in vec3 at; flat in vec4 look; flat in vec3 side; layout(location=0) out vec4 o; layout(location=1) out vec4 g; uniform vec3 uEye;
    void main(){
      float whorls = 7.0 + 4.0*look.x, k = q.y*whorls + look.x*5.0, f = fract(k), h = hash1(uint(int(floor(k))*2 + int(q.x > 0.0)) + uint(look.y*4096.0)*64u);
      float r = pow(1.0 - q.y, 0.85)*(0.55 + 0.45*(1.0 - f))*(0.72 + 0.28*h) + 0.015; if (abs(q.x) > r) discard;
      float s = q.x/r; vec3 e = vec3(-side.z, 0, side.x), n = normalize(side*s + e*sqrt(max(0.0, 1.0 - s*s))*0.8 + vec3(0, 0.35 + 0.5*(1.0 - f), 0));
      o = vec4(distance(at, uEye), look.w, 0, 1); float top = 1.0 - look.z;
      // Normal, share of the sky, share of the Sun.
      g = vec4(n.xz*0.5 + 0.5, (0.30 + 0.70*q.y)*(0.55 + 0.45*(1.0 - f)), smoothstep(top - 0.25, top + 0.25, q.y)*(0.6 + 0.4*(1.0 - f)));
    }`);
  // Trees near the camera have boughs: strips that turn to us round their own axes, ragged with twigs. A small map of the sites comes first,
  // so that a tree is worked out once and not for each of its corners.
  const [NEAR, PLOT, BOUGHS] = E.q > 2 ? [600, 128, 84] : [300, 64, 48];         // up to which distance, m; sites along the edge of the map; boughs to a tree
  P.grove = E.shader('land.grove', `
    #include <land>
    #include <land-ground>
    #include <land-tree>
    in vec2 uv; layout(location=0) out vec4 foot; layout(location=1) out vec4 look; uniform vec3 uEye; uniform ivec2 uCorner;
    void main(){
      ivec2 c = uCorner + ivec2(gl_FragCoord.xy); Tree T = tree(c); float d = distance(T.foot.xz, uEye.xz); vec4 r = site(c);
      bool near = d > 12.0 && d < ${NEAR}.0*(0.8 + 0.4*r.y);
      foot = vec4(T.foot, near ? T.tall : 0.0); look = vec4(T.wide, T.sunny, T.kind, r.x); }`);
  P.boughs = E.program('land.boughs', `
    #include <common>
    uniform highp sampler2D uFoot, uLook; uniform mat4 uVP; uniform vec3 uEye;
    out vec2 q; out vec3 at, n; flat out vec4 look; flat out float kind;
    void main(){
      ivec2 c = ivec2(gl_InstanceID % ${PLOT}, gl_InstanceID/${PLOT}); vec4 foot = texelFetch(uFoot, c, 0); gl_Position = vec4(2, 2, 2, 1); q = vec2(0);
      at = n = vec3(0); look = vec4(0); kind = 0.0; if (foot.w == 0.0) return;
      vec4 T = texelFetch(uLook, c, 0); int i = gl_VertexID/6, k = gl_VertexID % 6; k = k > 2 ? 6 - k : k; q = vec2(k & 1, k >> 1)*vec2(1, 2) - vec2(0, 1);
      uint id = uint(gl_InstanceID)*${BOUGHS}u + uint(i); vec3 h = hash3(id); float high = (float(i) + h.x)/${BOUGHS}.0, turn = float(i)*2.39996 + T.w*TAU,
        wide = foot.w*T.x + 0.6;
      vec3 out_ = vec3(cos(turn), 0, sin(turn)), root = foot.xyz + vec3(0, foot.w*(0.05 + 0.93*high), 0);
      float reach = wide*pow(1.0 - high, 0.85)*(0.75 + 0.5*h.y) + 0.25, thick = 0.20*reach + 0.016*foot.w;
      // The first is the stem, with what is dark round it.
      vec3 axis = normalize(out_ + vec3(0, mix(-0.55, 0.9, high*high), 0));
      if (i == 0){ root = foot.xyz; axis = vec3(0, 1, 0); reach = foot.w*0.97; thick = wide*0.42; }
      vec3 side = normalize(cross(axis, uEye - root - axis*0.5*reach)); at = root + axis*reach*q.x + side*thick*q.y;
      n = i == 0 ? side*q.y + normalize(uEye - at)*0.6 : out_*0.8 + vec3(0, 0.45, 0) + side*q.y*0.5; high = i == 0 ? q.x : high; float top = 1.0 - T.y;
      look = vec4(h.z, i == 0 ? 0.25 : 1.0, high, smoothstep(top - 0.25, top + 0.25, high)); kind = T.z; gl_Position = uVP*vec4(at, 1);
    }`, `
    #include <common>
    in vec2 q; in vec3 at, n; flat in vec4 look; flat in float kind; layout(location=0) out vec4 o; layout(location=1) out vec4 g; uniform vec3 uEye;
    void main(){
      float twig = q.x*(8.0 + 4.0*look.x) - abs(q.y)*1.7 + look.x*7.0, f = fract(twig),
        h = hash1(uint(int(floor(twig))*2 + int(q.y > 0.0) + 64) + uint(look.x*65536.0));
      float w = pow(max(1.0 - q.x, 0.0), 0.7)*(0.45 + 0.55*smoothstep(0.0, 0.2, q.x))*(0.55 + 0.45*h)*(1.0 - 0.55*f) + 0.05; if (abs(q.y) > w) discard;
      float shown = look.y*(0.35 + 0.65*q.x)*(1.0 - 0.35*f); o = vec4(distance(at, uEye), kind, 0, 1);
      g = vec4(normalize(n).xz*0.5 + 0.5, (0.35 + 0.65*look.z)*shown, look.w*shown);
    }`);
  // Water close to the lens: fourteen trains of waves from 9 to 0.5 m long, each as fast as deep water lets it run, crests sharper than troughs.
  E.glsl['land-chop'] = `
    uniform float uChop;                                                                     // how far the wind has got up, 0..1
    vec3 chop(vec2 p, float foot, int trains){                                               // height, m, and its gradient; foot: metres per pixel
      vec3 r = vec3(0); float k = 0.7;
      for (int i = 0; i < trains; i++){
        float a = 0.9 + 1.1*sin(float(i)*2.4), x; vec2 d = vec2(cos(a), sin(a)); x = k*dot(d, p) - sqrt(9.81*k)*uTime + float(i)*1.7;
        float w = exp(sin(x) - 1.0); r += 0.06/k*smoothstep(1.6, 0.6, foot*k)*vec3(w - 0.466, w*k*cos(x)*d); k *= 1.25; }
      return uChop*r;
    }`;
  // Light scattered towards the eye by air, haze, rain and valley fog, with the mountains' shadows in it.
  // Drawn at a fraction of the size. Pixels take turns: one in SHARE is computed each frame, history stands in for the others.
  const AIR = E.q > 2 ? 2 : 4, SHARE = E.q > 2 ? 4 : 2;
  E.glsl['land-air'] = `
    #define AIR ${AIR}
    #define SHARE ${SHARE}
    // The full-size pixel that p stands for; the last row can hang over the edge.
    #define AT(p) min((p)*AIR + AIR/2, textureSize(uT, 0) - 1)`;
  P.air = E.shader('land.air', `
    #include <land-air>
    #include <land>
    #include <camera>
    #include <blue>
    in vec2 uv; out vec4 o; uniform sampler2D uT; uniform sampler3D uMist; uniform float uFog, uRain, uBow;
    const float LID = 620.0;                                                                 // top of the valley fog
    // Fog pools on the valley floors (ground height y0) and over the lake. Detail finer than the step dt is left out.
    float fog(vec3 p, float y0, float dt){
      float pool = textureLod(uTile, (p.xz + uWind*0.02)/8300.0 + vec2(0.13, 0.41), 0.0).a;
      float m = mix(textureLod(uMist, vec3(p.x + uTime*7.0, p.y*1.5, p.z - uTime*3.0)/1300.0, 0.0).r, 0.5, smoothstep(200.0, 900.0, dt));
      float n = dt > 260.0 ? 0.45 : mix(textureLod(uMist, vec3(p.x + uTime*5.0, p.y*1.2 - uTime*1.5, p.z)/390.0, 0.0).g, 0.45, smoothstep(90.0, 260.0, dt));
      float top = mix(46.0, 110.0 + 420.0*(pool - 0.32), smoothstep(-30.0, 60.0, y0));
      return uFog*mix(1.0, 0.4, smoothstep(0.0, 70.0, y0))*smoothstep(0.0, 110.0, top + 230.0*(m - 0.5) + 80.0*(n - 0.45) - p.y)
        *smoothstep(0.40, 0.56, pool + 0.35*(m - 0.5));
    }
    // Descartes' bow in ten colours. Each starts sharply at its own angle from the point opposite the Sun, red at 42.4° and violet at 40.6°, and tails off
    // inwards, so they overlap to pastels; the half degree of the Sun's disc softens them. The second bow is reversed and fainter, from 50.4° to 53.6°.
    vec3 rainbow(float c){
      float a = degrees(acos(clamp(-c, -1.0, 1.0))); vec3 s = vec3(0), all = vec3(0);
      for (int k = 0; k < 10; k++){
        float u = (float(k) + 0.5)/10.0, x = mix(42.45, 40.60, u) - a, y = a - mix(50.4, 53.6, u);
        vec3 w = vec3(smoothstep(0.52, 0.16, u) + 0.22*smoothstep(0.84, 1.0, u), smoothstep(0.10, 0.34, u)*smoothstep(0.80, 0.50, u),
          smoothstep(0.42, 0.70, u));
        all += w; s += w*smoothstep(-0.27, 0.27, x)/sqrt(max(x, 0.0) + 0.16)*exp(-max(x, 0.0)*0.45);
        s += w*0.22*smoothstep(-0.4, 0.4, y)/sqrt(max(y, 0.0) + 0.3)*exp(-max(y, 0.0)*0.45); }
      return mix(vec3(luma(s)), s, 0.72)/all;
    }
    void main(){
      ivec2 px = ivec2(gl_FragCoord.xy); int mine = SHARE == 2 ? px.x + px.y : (px.x & 1) + 2*(px.y & 1);
      if (mine % SHARE != int(uFrame) % SHARE){ o = vec4(0, 0, 0, -1); return; }
      vec2 hit = texelFetch(uT, AT(px), 0).rg; float j = blue(gl_FragCoord.xy), T = min(hit.x, 45000.0);
      vec3 rd = cameraRay(uv), L = vec3(0), tr = vec3(1), dome = meanSky();
      if (rd.y > 0.0) T = min(T, max(5200.0 - uEye.y, 0.0)/rd.y + 1.0);
      // Two sets of steps are merged on the way: one spread over the whole ray, one packed into the fog layer between f0 and f1.
      bool above = uEye.y > LID; float edge = min((LID - uEye.y)/(abs(rd.y) < 1e-5 ? 1e-5 : rd.y), T), pack = above ? 1.0 : 2.4;
      float f0 = above ? (rd.y < 0.0 ? edge : T) : 0.0, f1 = min(above || rd.y <= 0.0 ? T : edge, f0 + 16000.0); if (uFog == 0.0) f0 = f1 = T;
      float c = dot(rd, uSun), pr = phaseR(c), pm = 0.7*phaseM(c, 0.76) + 0.3*phaseM(c, 0.2), pc = 0.6*phaseM(c, 0.8) + 0.4*phaseM(c, -0.1), prev = 0.0,
        clear = hit.y == 0.0 ? 0.0 : 1.0;
      vec3 bow = uBow > 0.0 ? uBow*0.013*rainbow(c) : vec3(0); int ia = 1, ib = 0;
      float most = uFog > 0.0 ? 10.0 : 28.0;
      for (int i = 0; i < 28; i++){
        float ta = float(ia) <= most ? T*sq(float(ia)/most) : 1e9, tb = ib < 14 && f1 > f0 ? mix(f0, f1, pow(float(ib)/13.0, pack)) : 1e9, t1 = min(ta, tb);
        if (t1 > T + 1.0) break; if (ta <= tb) ia++; else ib++;
        float dt = t1 - prev, t = prev + dt*j; if (dt <= 0.01) continue; prev = t1; vec3 p = uEye + rd*t;
        float y = max(p.y, 0.0), y0 = textureLod(uShade, p.xz/SIZE, 0.0).x;
        float D = uFog > 0.0 && p.y < LID ? fog(p, y0, max(dt, 0.065*t))*smoothstep(16000.0, 10000.0, t - f0) : 0.0,
          thick = D > 0.0 ? exp(-fog(p + uSun*230.0, y0, 200.0)*480.0) : 1.0;
        // what the ray passes through: air bR, haze bM, fog D, shafts of rain W, rain too far away to tell apart M
        vec3 bR = ATM_BR*1e-3*exp(-y/8000.0)*clear*(1.0 - 0.9*uGloom);
        float bM = uHaze*exp(-y/900.0)*clear, W = 0.0, M = uRain*3.2*pow(t/45000.0, 3.0)*exp(-y/2500.0);
        if (uRain > 0.0){                                                                    // rain hangs from the clouds in shafts that slant with the wind
          float m = tile(p.xz + uWind + vec2(0.5, 0.2)*y, 9000.0, dt).r, soft = min(dt*4e-5, 0.12);
          W = uRain*(0.04 + 4.0*smoothstep(0.62 - soft, 0.74 + soft, m))*smoothstep(5200.0, 3400.0, y);
          M *= 0.35 + 1.8*smoothstep(0.38, 0.64, tile(p.xz + vec2(0.35*y, 0), 31000.0, dt*0.5).r); }
        vec3 S = sunAt(y)*(sunlight(p, p.y - y0, dt)*(bR*pr + bM*pm + D*(pc*thick*1.2 + 0.17*pow(thick, 0.35)) + W*0.014) + uRain*bow);
        S += dome*(0.45*bR + 0.5*bM + D*(0.55 + 0.35*thick) + W*0.2) + M*vec3(0.17, 0.19, 0.22); vec3 ext = bR + bM*1.1 + D + W + M, st = exp(-ext*dt);
        L += tr*(S - S*st)/max(ext, 1e-9); tr *= st; if (tr.g < 0.004) break;
      }
      o = vec4(L, dot(tr, vec3(0.3333)));
    }`);
  // Averages the dither of neighbouring rays, but not across the outline of a ridge, and then over time: the layer is too coarse for the resolver at the end.
  P.calm = E.shader('land.calm', `
    #include <land-air>
    #include <finite>
    #include <common>
    #include <camera>
    in vec2 uv; layout(location=0) out vec4 o; layout(location=1) out vec4 far;
    uniform sampler2D uAir, uT, uOld, uOldT; uniform mat4 uPast; uniform float uKeep;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy), hi = textureSize(uAir, 0) - 1; float t = texelFetch(uT, AT(p), 0).r, s = 0.0; bool sky = t > 6e4; o = vec4(0);
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){
        ivec2 q = clamp(p + ivec2(x, y), ivec2(0), hi); vec4 a = texelFetch(uAir, q, 0); if (a.a < 0.0) continue;        // a pixel that rests
        float w = float((2 - abs(x))*(2 - abs(y)))*(sky && (x != 0 || y != 0) ? 0.15 : 1.0)*exp(-12.0*abs(texelFetch(uT, AT(q), 0).r - t)/t) + 1e-6;
        o += w*a; s += w; }
      o /= s; far = vec4(t, 0, 0, 1); if (broken(o.rgb + o.a)) o = vec4(0, 0, 0, 1);
      vec4 c = uPast*vec4(uEye + cameraRay(uv)*(sky ? 45000.0 : min(t, 5000.0)), 1); vec2 q = c.xy/max(c.w, 1e-3)*0.5 + 0.5;
      if (c.w <= 0.0 || any(lessThan(q, vec2(0))) || any(greaterThan(q, vec2(1)))) return;
      float d = texelFetch(uOldT, ivec2(q*vec2(hi + 1)), 0).r, k = texelFetch(uAir, p, 0).a < 0.0 ? 0.5 + 0.5*uKeep : pow(uKeep, float(SHARE));
      k *= step(0.01, uKeep)*exp(-6.0*abs(d - t)/max(d, t));
      o = mix(o, textureLod(uOld, q, 0.0), k); if (broken(o.rgb + o.a)) o = vec4(0, 0, 0, 1);          // or it would stay for good
    }`);
  // The storm that fed the rivers draws off to the north: thunderheads up to 13 km high, some 45 km away. They are kept on a backdrop that stands in the world,
  // as shares of (direct sunlight, diffused sunlight, skylight, what is seen through). Colours come later, so the backdrop only has to follow the shape:
  // one column in eight is drawn every few frames, and only what lies in view.
  const BACK = [1600, 160];                                            // texels, evenly spaced in angle
  E.glsl['land-storm'] = `
    const vec2 BACK = vec2(${BACK});
    const float MIDDLE = 13000.0, FAR = -25000.0, WIDE = 2.6, TALL = 15000.0;                // where it stands, m; its width in radians, its height
    vec2 onBackdrop(vec3 p, vec3 rd){ vec2 q = p.xy + rd.xy*(FAR - p.z)/min(rd.z, -0.02); return vec2(0.5 + atan((q.x - MIDDLE)/49000.0)/WIDE, q.y/TALL); }
    vec3 ofBackdrop(vec2 uv){ return vec3(MIDDLE + 49000.0*tan((uv.x - 0.5)*WIDE), uv.y*TALL, FAR); }
    int column(int y, int turn){ return (turn*5 + y*3) & 7; }`;
  P.storm = E.shader('land.storm', `
    #include <land>
    #include <land-storm>
    in vec2 uv; out vec4 o; uniform vec3 uEye; uniform sampler3D uMist; uniform int uTurn, uAll; uniform vec2 uShift; uniform mat4 uVP;
    // Where each tower stands along and across the line, its height and its radius, km. The line
    // climbs away from the evening Sun, so that every tower catches its light.
    const vec4 TOWERS[18] = vec4[](
      vec4(-66, 1, 6.2, 3.0), vec4(-57, -2, 8.0, 3.4), vec4(-41, 1, 5.2, 2.2), vec4(-35, 0, 6.6, 2.6), vec4(-29, -1, 8.8, 3.2), vec4(-10, 1, 4.8, 2.0),
      vec4(3, 1, 5.0, 2.0), vec4(8, 0, 6.0, 2.2), vec4(13, 1, 6.8, 2.4), vec4(18, -0.7, 8.6, 2.7), vec4(23, 1, 9.2, 2.6), vec4(27, -1, 11.6, 3.0),
      vec4(32, 0, 13.2, 3.4), vec4(37, 1, 9.4, 2.6), vec4(42, 0, 5.6, 2.2), vec4(60, 0, 6.2, 3.0), vec4(68, -1, 8.4, 3.8), vec4(92, 0, 7.6, 4.4));
    // Kilometres inside the cloud, negative outside: towers that grow out of a roll of low cloud, with a skin of round heads upon round heads.
    float swell(vec3 p, float fine){
      vec3 q = p*1e-3 - vec3(uWind.x*5e-5, 0, FAR*1e-3); float w = exp2(2.0*(1.9 - length(vec2(q.y - 2.4, q.z))));
      for (int i = 0; i < 18; i++){
        vec4 c = TOWERS[i]; w += exp2(2.0*(c.w*(1.15 - 0.045*q.y) - length(vec3(q.x - c.x, max(q.y - c.z + c.w, 0.0), q.z - c.y)))); }
      w = log2(w)/2.0; if (w < -2.4) return w + 1.2;
      float heads = textureLod(uMist, p/7400.0, 0.0).r - 0.5;
      w += 2.2*(textureLod(uMist, p/27000.0, 0.0).r - 0.5) + 1.7*heads + 0.55*(textureLod(uMist, p/2500.0, 0.0).r - 0.5);
      if (fine > 0.0) w += 0.18*(textureLod(uMist, p/880.0, 0.0).r - 0.5);
      return min(w, q.y - 1.7 + 1.4*heads);
    }
    void main(){
      vec2 c = floor(gl_FragCoord.xy); c.x = c.x*8.0 + float(column(int(c.y), uTurn)); vec3 at = ofBackdrop((c + 0.5 + uShift)/BACK), rd = normalize(at - uEye);
      vec4 q = uVP*vec4(at, 1); o = vec4(-1); if (uAll == 0 && abs(q.x) > 1.2*q.w) return;
      o = vec4(0, 0, 0, 1); float up = max(rd.y, 1e-4), t = max((FAR + 9000.0 - uEye.z)/rd.z, (1300.0 - uEye.y)/up);
      float end = min((FAR - 9000.0 - uEye.z)/rd.z, (14600.0 - uEye.y)/up);
      float was = t, near = -9.0, best = t, w;
      for (int i = 0; i < 40 && t < end; i++){
        w = swell(uEye + rd*t, 0.0); if (w > near){ near = w; best = t; }
        if (w > 0.0) break; was = t; t += max(-600.0*w, 150.0); }
      if (near < -0.3) return;                                                               // passes well clear of the cloud
      if (near > 0.0) for (int i = 0; i < 5; i++){ float m = 0.5*(was + t); if (swell(uEye + rd*m, 1.0) > 0.0) t = m; else was = m; } else t = best;
      vec3 p = uEye + rd*(t + 40.0); float tau = 0.0, s = 80.0; w = swell(p, 1.0); o.a = near > 0.0 ? 0.0 : 1.0 - smoothstep(-0.08, 0.04, w);
      // Light: how much cloud lies towards the Sun, in a cone, so that far shadows are soft; does the surface face the Sun; and how much
      // sky does it see from a nook between heads and from a bay between towers?
      for (int i = 0; i < 6; i++, s *= 2.2){ float soft = 0.05 + 0.3e-3*s; tau += s*0.8/150.0*smoothstep(-0.3*soft, soft, swell(p + uSun*s, 1.0)); }
      float facing = clamp((w - swell(p + uSun*300.0, 0.0))/0.3, 0.0, 1.0);
      float nook = clamp(0.5 - swell(p + vec3(0, 450, 300), 0.0)/1.3, 0.0, 1.0), bay = clamp(0.5 - swell(p + vec3(0, 1500, 1300), 0.0)/3.0, 0.0, 1.0);
      o.rgb = (1.0 - o.a)*vec3(exp(-0.5*tau)*(0.35 + 1.05*facing)*(0.15 + 1.15*nook*nook), exp(-0.12*tau), 0.35 + 0.50*nook + 0.45*bay);
    }`);
  P.weave = E.shader('land.weave', `
    #include <land-storm>
    in vec2 uv; out vec4 o; uniform sampler2D uNew, uOld; uniform int uTurn, uFollow; uniform float uKeep;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy); o = texelFetch(uOld, p, 0);
      if ((p.x & 7) == column(p.y, uTurn)){ vec4 n = texelFetch(uNew, ivec2(p.x >> 3, p.y), 0); if (n.a >= 0.0) o = mix(n, o, uKeep); return; }
      // Inside the cloud, resting columns follow the change of light around them.
      if (uFollow == 0 || o.a > 0.0) return;
      vec2 d = vec2(0); float s = 1e-3;
      for (int y = -3; y <= 3; y++){
        int c = column(p.y + y, uTurn), i = (p.x - c) >> 3;
        for (int k = 0; k < 2; k++, i++){
          vec4 n = texelFetch(uNew, ivec2(i, p.y + y), 0), u = texelFetch(uOld, ivec2(i*8 + c, p.y + y), 0);
          float x = float(i*8 + c - p.x), w = exp(-0.06*(x*x + float(y*y)));
          if (n.a == 0.0 && u.a == 0.0){ d += w*(n.rg - u.rg); s += w; } } }
      d /= s; o.rg = max(o.rg + sign(d)*max(abs(d) - 0.02, 0.0), 0.0);
    }`);
  P.view = E.shader('land.view', `
    #include <land-air>
    #include <land-storm>
    #include <land>
    #include <land-march>
    #include <land-ground>
    #include <land-chop>
    #include <camera>
    in vec2 uv; out vec4 o; uniform sampler2D uT, uG, uAir, uStorm, uLit, uTwin, uTwinG; uniform float uPx, uFrame, uShore; uniform mat4 uVP; vec3 dome;
    // Thin high cloud, combed by the wind and lit from the side by the low Sun: brightest where it is thinnest.
    vec3 cirrus(vec3 ro, vec3 rd){
      rd = normalize(vec3(rd.x, max(rd.y, 0.004), rd.z)); vec3 c = textureLod(uSky, skyUV(rd), 0.0).rgb; if (rd.y < 0.012) return c;
      vec2 p = ro.xz + rd.xz/rd.y*(7600.0 - ro.y) + uWind*0.4; float px = uPx*7600.0/(rd.y*rd.y);
      vec2 q = mat2(0.8, 0.6, -0.6, 0.8)*(p + 3600.0*(tile(p, 61000.0, px).gr - 0.5));
      float a = tile(q, 33000.0, px).r, b = tile(q*vec2(0.36, 1.0), 9000.0, px).g, f = tile(q*vec2(0.16, 1.0), 2700.0, px).b, g = dot(rd, uSun);
      float d = smoothstep(0.50, 0.80, a*0.66 + b*0.36 + (f - 0.5)*0.26)*smoothstep(0.012, 0.12, rd.y);
      return mix(c, sunAt(6400.0)*(0.085 + 0.40*phaseM(g, 0.70))*(0.60 + 1.0*exp(-3.0*d)) + dome*0.34, d*0.82);
    }
    vec3 hazed(vec3 c, vec3 rd, float t, float y0){
      float y1 = max(y0 + rd.y*t, 0.0), m = abs(y1 - y0) < 1.0 ? exp(-y0/900.0) : (exp(-y0/900.0) - exp(-y1/900.0))*900.0/(y1 - y0);
      vec3 e = exp(-(ATM_BR*0.9e-3 + uHaze*m)*t); return c*e + sky(normalize(vec3(rd.x, max(rd.y, 0.03), rd.z)))*0.7*(1.0 - e);
    }
    vec2 spread = vec2(0);                       // rough water spreads what it mirrors: over how many radians, and how far this ray lies from the middle
    // The sky as seen from anywhere, with the storm in front: bright on top, grey below, with rain trailing from its base; darker as long as it also
    // rains here.
    vec3 storm(vec3 ro, vec3 rd){
      vec3 c = cirrus(ro, rd); if (rd.z > -0.1) return c;
      vec2 at = onBackdrop(ro, rd), p = ofBackdrop(at).xy; float inside = smoothstep(0.0, 0.03, min(min(at.x, 1.0 - at.x), 1.0 - at.y)),
        far = (FAR - ro.z)/rd.z, px = uPx*far; vec3 back = textureLod(uSky, skyUV(rd), 0.0).rgb;
      if (p.y < 3600.0){
        float fall = 0.0, x = at.x + 0.25*(3600.0 - p.y)/TALL/WIDE;                            // its rain leans with the wind
        for (float k = -2.5; k < 3.0; k++) fall += (1.0 - textureLod(uStorm, vec2(x + k*2.7/BACK.x, 3600.0/TALL), 0.0).a)/6.0;
        float streak = 0.4 + 0.6*tile(vec2(p.x - 0.35*p.y, 0.02*p.y), 23000.0, 400.0).r;
        c = mix(c, mix(back, dome*vec3(0.42, 0.48, 0.55)*(1.0 - 0.6*uGloom), 0.6), inside*smoothstep(3600.0, 2300.0, p.y)*fall*streak); }
      vec2 wide = spread*far/TALL; float taps = clamp(ceil(wide.x*BACK.y/3.0), 1.0, 6.0); vec4 C = vec4(0);
      for (float k = 0.5; k < taps; k++) C += textureLod(uStorm, at + vec2(0, ((k + wide.y/max(wide.x, 1e-6))/taps - 0.5)*wide.x - wide.y), 0.0)/taps;
      C.rgb /= max(1.0 - C.a, 1e-3); C.a = mix(1.0, C.a, inside); if (C.a > 0.999) return c;
      // Noise that sticks to the cloud frays its edges more finely than the backdrop can.
      float n = abs(tile(p, 7200.0, px).b - 0.5) + 0.6*abs(tile(p.yx, 2700.0, px).b - 0.5) - 0.12;
      float T = taps > 1.0 ? C.a : smoothstep(0.10, 0.90, C.a - 5.0*n*C.a*(1.0 - C.a));
      float low = p.y - 3600.0*(tile(vec2(p.x, 0.3*p.y), 31000.0, 200.0).r - 0.5) - 1500.0*(tile(vec2(p.x, 0.5*p.y), 9000.0, 200.0).g - 0.5);
      T = mix(1.0, T, smoothstep(1500.0, 3300.0, low));                                      // its base hangs in lumps and dissolves in rain
      vec3 clean = exp(-ATM_BR*1e-3*far*exp(-0.5*(ro.y + p.y)/8000.0)*(1.0 - 0.75*uGloom));
      vec3 sun = sunAt(p.y)*mix(0.22, 1.0, smoothstep(1300.0, 7500.0, low))*(1.0 - 0.45*smoothstep(0.0, 0.5, uGloom));
      vec3 S = sun*(1.1*C.r*(0.15 + 0.5*phaseM(dot(rd, uSun), 0.72)) + 0.10*C.g + 0.012);                               // no brighter than a white wall
      S += mix(vec3(luma(dome)), dome, 0.10 + 0.15*p.y*1e-4)*mix(0.30, 0.65, p.y*1e-4)*C.b;
      return mix(mix(back, S, clean), c, T);
    }
    vec3 heaven(vec3 ro, vec3 rd){
      vec3 c = storm(ro, rd); if (uGloom == 0.0) return c;
      float up = max(rd.y, 0.01), px = uPx*HIGH/(up*up); vec2 p = ro.xz + rd.xz*HIGH/up + uWind;                 // its ragged underside
      // Shreds hang from it.
      vec2 e = rd.xy/max(-rd.z, 0.2); float a = tile(p, 13000.0, px).r, b = tile(p.yx, 3700.0, px).g;
      float rag = tile(vec2(e.x, 2.2*e.y)*9000.0 + uWind*0.3, 9000.0, 30.0).r;
      return mix(c, SLATE*(0.55 + 0.95*smoothstep(0.30, 0.70, mix(rag, 0.6*a + 0.4*b, smoothstep(0.10, 0.6, up)))),
        deck(rd, ((a - 0.5) + 0.5*(b - 0.5))*smoothstep(0.04, 0.20, up) + 1.5*(rag - 0.5)));
    }
    // The part of the air layer that lies in the first q of the way.
    vec4 before(vec4 a, float q){ if (q > 0.95) return a; float tr = pow(max(a.a, 1e-4), q); return vec4(a.rgb*(1.0 - tr)/max(1.0 - a.a, 1e-4), tr); }
    // What a reflected ray meets, and how far away. The ray is followed from the mirror image of
    // the eye, a distance t behind the water, so that its detail fits.
    vec4 mirror(vec3 p, vec3 r, float t, int steps){
      float q = march(p - r*t, r, t + 2.0, t + min(30000.0, (uTop - p.y)/max(r.y, 1e-3)), uPx*3.0, steps) - t;
      return q > 0.0 ? vec4(textureLod(uLit, (p + r*q).xz/SIZE, 0.0).rgb, q) : vec4(heaven(p, r), 1e9);
    }
    vec3 conifer(vec3 p, vec4 g, vec3 rd, float kind){
      vec3 n; n.xz = g.xy*2.0 - 1.0; n.y = sqrt(max(0.0, 1.0 - dot(n.xz, n.xz))); float back = pow(max(dot(rd, uSun), 0.0), 3.0);
      vec3 leaf = kind >= 4.0 ? vec3(0.190, 0.118, 0.022) : mix(vec3(0.042, 0.060, 0.026), vec3(0.070, 0.077, 0.029), fract(kind));
      return leaf/PI*(sunAt(p.y)*sunlight(p, 14.0)*g.w*(max(dot(n, uSun)*0.8 + 0.2, 0.0) + 0.8*back)*1.35 + textureLod(uAmb, p.xz/SIZE, 0.0).rgb*g.z);
    }
    // Near the lens waves stand up: follows the ray to where it meets them, and tells their slope there.
    vec2 crest(inout vec3 p, vec3 rd, inout float t){
      float foot = t*uPx, high = 0.4*uChop, near = smoothstep(150.0, 50.0, t), a = max(uEye.y - high, 0.0)/-rd.y, b = (uEye.y + high)/-rd.y, was = a,
        gap = high;
      for (int i = 1; i <= 12; i++){
        float q = mix(a, b, float(i)/12.0), g; p = uEye + rd*q; g = p.y - near*chop(p.xz, foot, 7).x;
        if (g < 0.0){ t = mix(was, q, gap/(gap - g)); break; } was = q; gap = g; }
      p = uEye + rd*t; return near*chop(p.xz, foot, 14).yz;
    }
    // The lake. Sets t to the distance of the mirror image, where the resolver has to look for it
    // in the last frame. Kept below that of the sky, to tell them apart.
    vec3 lake(vec3 p, vec3 rd, inout float t){
      vec2 lean = uChop > 0.0 && t < 150.0 ? crest(p, rd, t) : vec2(0); float foot = t*uPx/max(-rd.y, 0.02), depth = max(-height(p.xz), 0.0),
        wind = max(smoothstep(0.50, 0.68, tile(p.xz + uTime*6.0, 3700.0, 8.0).r), 0.4*uGloom);
      float amp = 0.008 + 0.05*wind, len = 74.0, rough = 0.012*(0.3 + wind);
      vec2 s = lean;                                                                         // slope of the water: waves, and noise for those too small to see
      for (int k = 0; k < 4; k++){
        vec4 w = tile(p.xz*(1.0 + 0.13*float(k)) + uTime*vec2(1.7, -1.1)*sqrt(len*0.2)*(k % 2 == 0 ? 1.0 : -1.0), len, foot); s += amp*(w.rg - 0.5);
        rough += 0.12*amp*smoothstep(0.3*len, 1.5*len, foot); len *= 0.31; amp *= 1.05; }
      vec2 e = rough*(fract(vec2(ign(gl_FragCoord.xy, 0.0), ign(gl_FragCoord.yx + 71.0, 0.0)) + uFrame*vec2(0.618034, 0.754878)) - 0.5);
      s += e; spread = vec2(2.5*rough, -2.0*dot(e, normalize(rd.xz)));
      vec3 n = normalize(vec3(s.x, 1, s.y)), r = reflect(rd, n); r.y = abs(r.y) + 1e-3;
      float F = (0.02 + 0.98*pow(1.0 - max(dot(n, -rd), 0.0), 5.0))*(1.0 - 0.45*uGloom);
      // The river's plume of rock flour.
      vec4 f = flow(p.xz); float silt = smoothstep(5.0, 11.0, f.y)*smoothstep(4.0*f.y + 30.0, f.y, abs(f.x));
      vec3 clear = mix(vec3(0.006, 0.027, 0.033), vec3(0.085, 0.120, 0.082), exp(-depth*0.22)), body = mix(clear, vec3(0.20, 0.27, 0.27), silt);
      body *= (1.0 - 0.5*uGloom)*(dome*0.7 + sunAt(0.0)*sunlight(p, 1.0)*uSun.y*0.35);
      vec4 m = mirror(vec3(p.x, 0.5, p.z), r, t, 96);
      if (uShore > 0.0){                                                                     // trees come from their own mirrored drawing
        vec3 down = vec3(r.x, -r.y, r.z)*200.0; vec4 at = uVP*vec4(p + down, 1);
        ivec2 k = clamp(ivec2((at.xy/at.w*0.5 + 0.5)*vec2(textureSize(uTwin, 0))), ivec2(0), textureSize(uTwin, 0) - 1); vec2 d = texelFetch(uTwin, k, 0).rg;
        if (d.x > t && d.x < t + m.w){
          vec3 v = uEye + normalize(p + down - uEye)*d.x; m = vec4(conifer(vec3(v.x, abs(v.y), v.z), texelFetch(uTwinG, k, 0), r, d.y), d.x - t); } }
      // The fog in front of the mirrored range is taken from the air layer, where the eye would see
      // the reflected ray go. Outside the picture there is only haze.
      vec4 v = uVP*vec4(p + r*2500.0, 1); vec2 at = v.xy/v.w*0.5 + 0.5; float on = v.w > 0.0 ? smoothstep(0.0, 0.08, min(at.y, 1.0 - at.y)) : 0.0;
      at = clamp(at, 0.0, 0.999);
      vec4 A = before(textureLod(uAir, at, 0.0), (t + m.w)/min(texelFetch(uT, ivec2(at*vec2(textureSize(uT, 0))), 0).r, 45000.0));
      m.rgb = mix(m.w < 1e8 ? hazed(m.rgb, r, m.w, 0.0) : m.rgb, m.rgb*A.a + A.rgb, on);
      t = min(t + m.w, 44000.0); return mix(body, m.rgb, F) + sunAt(0.0)*sunlight(p, 1.0)*0.35*pow(max(dot(r, uSun), 0.0), 900.0);
    }
    // Rivers are rough and catch the sky from every angle. Those of the moor are clear and dark, those from high mountains milky with rock flour.
    vec3 river(vec3 p, vec3 rd, vec3 n, float t, float wide, float wet){
      n = normalize(vec3(n.x*0.15, 1, n.z*0.15)); vec3 r = reflect(rd, n); r.y = abs(r.y) + 0.02;
      float F = (0.08 + 0.92*pow(1.0 - max(dot(n, -rd), 0.0), 2.8))*mix(0.5, 1.0, wide), old = peaks(); vec3 silver = dome + sunAt(6400.0)*0.032;
      if (old < 1.0 && wet < 0.15) return (0.35 + 0.65*F)*mix(SLATE*1.5, silver, 0.4);       // soaked ground shines, but mirrors nothing in particular
      float clear = smoothstep(0.5, 1.0, old); vec4 m = vec4(0, 0, 0, 1e9);
      if (clear > 0.0) m = t < 6000.0 ? mirror(p + vec3(0, 2, 0), r, t, 48) : vec4(heaven(p, r), 1e9);
      vec3 sheen = m.w < 1e8 ? hazed(m.rgb, r, m.w, p.y) : m.rgb, body = mix(vec3(0.028, 0.035, 0.038), vec3(0.20, 0.27, 0.28)*mix(0.3, 1.0, wide), old);
      if (old < 1.0){                                                                        // above the moor the rain cloud is torn: slate and silver
        vec2 q = p.xz + r.xz/r.y*HIGH + uWind; float gust = tile(p.xz + uWind, 1300.0, 20.0).r;
        float gap = smoothstep(0.46, 0.64, 0.7*tile(q, 11000.0, 30.0).r + 0.3*tile(q.yx, 4100.0, 30.0).g + 0.14*(gust - 0.5));
        F = mix(0.35 + 0.65*F, F, old); sheen = mix(mix(SLATE*1.5, silver, gap), sheen, clear); }
      return mix(body*(dome + sunAt(p.y)*sunlight(p, 1.0)*uSun.y/PI), sheen, F);
    }
    void main(){
      crisp = 0.6*float(${SCALE}); ivec2 px = ivec2(gl_FragCoord.xy); vec2 hit = texelFetch(uT, px, 0).rg; float t = hit.x, image = t;
      vec3 rd = cameraRay(uv), p = uEye + rd*t, c; dome = meanSky(); slant = rd.xz/max(-rd.y, 0.05);
      if (hit.y == 0.0) c = heaven(uEye, rd) + sunDisc(rd, uSun)*0.0015*sunAt(max(uEye.y, 0.0))*(1.0 - min(1.0, uGloom*2.0));
      else if (hit.y == 1.0){
        Ground G = ground(p.xz, t*uPx);
        if (t < 2200.0 && dot(G.n, uSun) > 0.0 && sunlight(p, 0.0) > 0.0) G.sun *= mix(trunks(p.xz, G.n, p.y, G.wood), 1.0, smoothstep(1500.0, 2200.0, t));
        c = lit(p, G); if (G.wet > 0.0) c = mix(c, river(p, rd, G.n, t, G.wide, G.wet), G.wet);
        c = mix(c, dome*0.55 + sunAt(p.y)*sunlight(p, 20.0)*0.05, G.mist);
      } else if (hit.y == 2.0) c = lake(p, rd, image);
      else c = conifer(p, texelFetch(uG, px, 0), rd, hit.y);
      // Joint-bilateral upsampling of the small air layer. Where this pixel is nearer than the sample, only that part of the air is in front of it.
      vec2 q = gl_FragCoord.xy/float(AIR) - 0.5, fr = fract(q); ivec2 b = ivec2(floor(q)), hi = textureSize(uAir, 0) - 1; vec4 A = vec4(0);
      float s = 0.0, nearest = 1e9;
      for (int k = 0; k < 4; k++){
        ivec2 i = ivec2(k & 1, k >> 1), e = clamp(b + i, ivec2(0), hi); vec2 u = mix(1.0 - fr, fr, vec2(i)); float d = texelFetch(uT, AT(e), 0).r;
        float w = (u.x*u.y/(1e-3 + abs(d - t)/max(d, t)) + 1e-5)*(d > 6e4 == t > 6e4 ? 1.0 : 1e-4);      // sky and ground do not mix
        A += w*before(texelFetch(uAir, e, 0), t/min(d, 45000.0)); s += w; nearest = min(nearest, d); }
      if (hit.y > 0.0 && nearest > 6e4) c = hazed(c, rd, t, uEye.y);                         // samples of the sky leave out the clear air
      A /= s; o = vec4(c*A.a + A.rgb, hit.y == 0.0 ? min(45000.0, 7600.0/max(rd.y, 0.1)) : hit.y == 2.0 ? image : -t);  // negative: rises with the ground
    }`);
  // Averages the jittered frames. Unlike the engine's resolver it follows the ground, which rises by several metres a frame while the years race past
  // and would smear, and it can fill a picture larger than the frames: every pixel takes the nearest sample, and trusts it the less the farther away it is.
  P.settle = E.shader('land.settle', `
    #include <common>
    #include <camera>
    #include <sampling>
    #include <finite>
    in vec2 uv; out vec4 o; uniform sampler2D uNew, uOld, uNow, uWas; uniform mat4 uPast; uniform vec2 uSize, uShift; uniform float uKeep, uRise, uRough;
    vec3 enc(vec3 c){ c /= 1.0 + max3(c); return vec3(dot(c, vec3(0.25, 0.5, 0.25)), 0.5*(c.r - c.b), 0.5*c.g - 0.25*(c.r + c.b)); }
    vec3 dec(vec3 c){ float t = c.x - c.z; vec3 r = max(vec3(t + c.y, c.x + c.z, t - c.y), 0.0); return r/max(1.0 - max3(r), 1e-3); }
    void main(){
      ivec2 hi = textureSize(uNew, 0) - 1; vec2 g = uv*vec2(hi + 1) + uShift, off = (fract(g) - 0.5)*uSize/vec2(hi + 1); ivec2 p = ivec2(floor(g));
      vec3 c = vec3(0), m = c, v = c, w = c, rd = cameraRay(uv); float d = 1e9, own = 0.0, n = 0.0;
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){
        vec4 s = texelFetch(uNew, clamp(p + ivec2(x, y), ivec2(0), hi), 0); vec3 e = enc(s.rgb); m += e/9.0; v += e*e/9.0;
        if (abs(s.a) < abs(d)) d = s.a; if (s.a > 0.0){ w += e; n++; } if (x == 0 && y == 0){ c = e; own = s.a; } }
      // Rough water: nine rays make one sample.
      float rough = own > 0.0 && own < 44500.0 && rd.y < 0.0 ? uRough : 0.0; if (rough > 0.0) c = mix(c, w/n, rough);
      vec3 at = uEye + rd*abs(d);
      if (d < 0.0 && uRise > 0.0){ ivec2 i = ivec2(floor(at.xz*${512 / SIZE})) & 511; at.y -= texelFetch(uNow, i, 0).r - texelFetch(uWas, i, 0).r; }
      vec4 k = uPast*vec4(at, 1); vec2 q = k.xy/max(k.w, 1e-3)*0.5 + 0.5;
      float keep = k.w <= 0.0 || any(lessThan(q, vec2(0))) || any(greaterThan(q, vec2(1))) ? 0.0 : uKeep;
      // Clipped to what the neighbours allow.
      vec3 old = enc(texCR(uOld, q, uSize).rgb) - m, box = 1.1*sqrt(max(v - m*m, 0.0)) + 1e-4 + 0.12*rough; old = m + old/max(1.0, max3(abs(old)/box));
      o = vec4(dec(mix(old, c, (1.0 - keep)*mix(1.0, exp(-dot(off, off)), keep))), 1); if (broken(o.rgb)) o = vec4(0, 0, 0, 1);
    }`);
  // Averaging softens; this steepens edges again, never beyond the values of the neighbours.
  P.crisp = E.shader('land.crisp', `
    in vec2 uv; out vec4 o; uniform sampler2D src;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy), hi = textureSize(src, 0) - 1, x = ivec2(1, 0); vec3 c = texelFetch(src, p, 0).rgb;
      vec3 a = texelFetch(src, max(p - x, 0), 0).rgb, b = texelFetch(src, min(p + x, hi), 0).rgb, d = texelFetch(src, max(p - x.yx, 0), 0).rgb,
        e = texelFetch(src, min(p + x.yx, hi), 0).rgb;
      o = vec4(clamp(c + 0.25*(4.0*c - a - b - d - e), min(c, min(min(a, b), min(d, e))), max(c, max(max(a, b), max(d, e)))), 1);
    }`);
  // Cloud, or foam, that tears: slices of it hang across our path, come towards us and fly past the
  // lens. The farthest tear first. Returns light × share, share.
  E.glsl['land-shreds'] = `
    uniform highp sampler3D uMist; uniform float uTorn;
    vec4 shreds(vec3 rd, vec3 to, float way, vec3 drift, float size){                        // to: where we fly; way: how far we have come; size: 1 for a cloud
      const float SLICES = 14.0; float apart = 45.0*size, along = max(dot(rd, to), 0.2), left = 1.0, L = 0.0;
      for (float k = 1.0 - fract(way/apart); k < SLICES && left > 0.004; k++){               // each fades in far off and out before the lens
        float s = k*apart/along; vec3 p = (rd*s + to*way + drift)/size; s /= size;
        float big = textureLod(uMist, p/1100.0, 0.0).r, mid = textureLod(uMist, p/390.0, 0.0).r, fine = textureLod(uMist, p/130.0, 0.0).r;
        fine = mix(fine, 0.5, smoothstep(120.0, 420.0, s)); float n = 0.60*big + 0.28*mid + 0.12*fine, torn = uTorn + 2e-4*s;
        float a = (1.0 - exp(-(0.4 + uTorn)*smoothstep(torn - 0.10, torn + 0.10, n)))*smoothstep(0.0, 67.0, s)*smoothstep(SLICES, 0.7*SLICES, k);
        L += left*a*exp2(14.0*(0.2*big + 0.4*mid + 0.4*fine - 0.495)); left *= 1.0 - a;
      }
      return vec4(L, L, L, 1.0 - left);
    }`;
  // The rain cloud we fall through, as in the act before: slices square to the view, lit from above, that stream from the point we fly to. As uTorn grows it
  // opens from there outwards, and its last rags fly past at the edges.
  P.cloud = E.shader('land.cloud', `
    #include <common>
    #include <camera>
    #include <lightning>
    in vec2 uv; out vec4 o; uniform highp sampler3D uMist; uniform vec3 uWhite; uniform float uWay, uTorn, uShut;
    void main(){
      const float SLICES = 14.0, APART = 70.0; vec3 rd = cameraRay(uv), to = cameraRay(vec2(0.353, 0.300)), L = vec3(0);
      float z = dot(rd, uCamZ), left = 1.0, drops = 0.0, open = smoothstep(0.45, 0.62, uTorn);
      vec2 bolt = stroke(uv); vec3 glow = vec3(0); bool struck = uBolt.y == 0.0;
      vec3 dim = uWhite*mix(mix(0.20, 0.80, open), 1.20, smoothstep(-0.55, 0.40, rd.y));     // of a rag that hangs alone we see the lit top
      float torn = uTorn + 0.35*open*(0.45 - length(cross(rd, to))), far = mix(SLICES, 5.0, open), soft = mix(0.09, 0.05, open);
      for (float k = 1.0 - fract(uWay*dot(to, uCamZ)/APART); k < far && left > 0.01; k++){
        float s = k*APART/z, behind = k*APART - uBolt.z; vec3 p = rd*s + to*uWay; float mid = textureLod(uMist, p/330.0, 0.0).r;
        if (behind > 0.0 && !struck){ struck = true; L += left*channel(bolt); }
        if (uBolt.y > 0.0) glow = lightOf(bolt, behind);
        float fine = 0.6*textureLod(uMist, p/170.0, 0.0).g + 0.4*textureLod(uMist, (p - 0.5*dot(p, to)*to)/71.0, 0.0).g - 0.5;
        float lit = saturate(0.45 + 1.4*(mid - textureLod(uMist, (p + vec3(0, 60, 0))/330.0, 0.0).r) + 2.0*fine);
        float thick = smoothstep(torn - soft, torn + soft, 0.66*textureLod(uMist, p/1100.0, 0.0).r + 0.34*mid + 0.34*fine);
        float c = (1.0 - exp(-2.2*thick))*smoothstep(0.0, 1.6, k)*smoothstep(far, 0.6*far, k);
        L += left*c*mix(dim, uWhite*mix(mix(0.15, 0.70, open), mix(2.0, 1.45, open), lit), exp(-s/900.0));
        L += left*c*glow*(0.35 + 1.1*lit)*(behind < 0.0 ? 1.0 - 0.75*c : 1.0); left *= 1.0 - c; }
      vec3 back = rd*900.0 + to*uWay; float rag = textureLod(uMist, back/1100.0, 0.0).r + 0.5*(textureLod(uMist, back/260.0, 0.0).g - 0.5);
      float shut = smoothstep(torn - 0.14, torn + 0.02, rag)*smoothstep(0.70, 0.56, uTorn);                                // the far side of the cloud
      shut = max(shut, smoothstep(0.46, 0.42, uTorn)); L += left*shut*(dim + glow); left *= 1.0 - shut;
      vec3 e = normalize(uCamX - dot(uCamX, to)*to); vec2 v = vec2(dot(rd, e), dot(rd, cross(e, to)))/dot(rd, to); float r = max(length(v), 1e-3); v /= r;
      for (int i = 0; i < 2; i++){                                                           // rain that streaks past
        vec2 g = vec2((atan(v.y, v.x)/TAU + 0.5)*(70.0 + 60.0*float(i)), (1.0/r + 0.015*uWay)*(1.4 + float(i))); vec3 h = hash3(ivec3(ivec2(floor(g)), i));
        g = fract(g) - vec2(0.2 + 0.6*h.x, 0.5); if (h.z < 0.12) drops += h.y*exp(-sq(g.x/0.09))*smoothstep(0.25, 0.0, abs(g.y))*smoothstep(0.05, 0.9, r); }
      o = mix(vec4(L + 0.5*uWhite*drops*(1.0 - open), 1.0 - left), vec4(uWhite, 1), uShut);
    }`);
  // Below the surface. This is the water in which the next act begins, with the same colours, sunbeams and lens, so that no cut shows:
  // see life.water.
  P.ripples = E.shader('land.ripples', `
    #include <ripples>
    in vec2 uv; out vec4 o; uniform float uTime; void main(){ o = vec4(ripples(uv, uTime), 0, 0, 1); }`);
  // The water line as it crosses the lens: how far a point of the picture is above it, m. The glass
  // is taken to be 2.4 × 1.1 m, or it would be over in two frames.
  E.glsl['land-line'] = `
    #include <land-chop>
    uniform vec3 uLens, uAcross;                                                             // where the lens is over the lake, and its horizontal axis
    float above(vec2 uv){ vec3 p = uLens + uAcross*(uv.x - 0.5)*2.4; return p.y + (uv.y - 0.5)*1.1 - chop(p.xz, 0.01, 14).x; }`;
  P.under = E.shader('land.under', `
    #include <common>
    #include <camera>
    uniform float uTime;
    #include <land-line>
    #include <land-shreds>
    in vec2 uv; out vec4 o; uniform sampler2D uFilm, uRipples; uniform vec3 uSun; uniform float uAge, uShafts, uAspect;
    const vec3 DEEP = vec3(0.003, 0.055, 0.085), MID = vec3(0.014, 0.270, 0.340), TOP = vec3(0.090, 0.660, 0.760), HAZE = vec3(0.050, 0.360, 0.400);
    // Bubbles strewn over the picture, at most one to a cell and crowded in places: how bright their rims and glints are. share: of the cells that have one.
    float froth(vec2 p, float share, float soft, uint seed){
      ivec2 i = ivec2(floor(p)); float L = 0.0;
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){
        ivec2 c = i + ivec2(x, y); vec4 h = hash4(uint(c.x + 512) + 1024u*(uint(c.y + 512) + 1024u*seed));
        if (h.w > share*(0.55 + 0.45*sin(0.9*float(c.x) + 2.0*sin(0.37*float(c.y) + float(seed))))) continue;
        vec2 d = (p - vec2(c) - h.xy)/(0.08 + 0.52*h.z*h.z*h.z); float l = length(d);
        L = max(L, smoothstep(1.0, 1.0 - soft, l)*(0.30 + 0.55*smoothstep(0.35, 0.95, l)*(0.6 + 0.4*d.y))
          + (1.0 - soft)*smoothstep(0.32, 0.08, length(d - vec2(-0.32, 0.42)))); }
      return L;
    }
    void main(){
      float e = above(uv);
      // Still in the air: the picture, bent where water climbs the glass, and upside down in the first drops.
      if (e > 0.0){
        float m = e/0.085, shade = 1.0; vec2 q = uv;
        if (m < 1.0){ q.y += 0.22*sq(1.0 - m); shade = mix(0.25, 1.0, smoothstep(0.0, 0.4, m)) + 0.6*exp(-sq((m - 0.75)/0.14)); }
        for (int i = 0; i < 16; i++){
          vec3 h = hash3(uint(i) + 77u); float r = mix(0.010, 0.050, h.z*h.z), age = uAge - 0.05*h.y;
          vec2 at = vec2(h.x, (7.0 + 9.0*h.y)*age - 22.0*age*age), d = (uv - at)*vec2(uAspect, 1.0)/r; float l = length(d);
          if (l > 1.0 || age < 0.0 || m < 0.5) continue;
          q = mix(at - (uv - at)*5.0, uv, smoothstep(0.75, 1.0, l)); m = 0.9;
          shade = mix(1.15, 0.55, smoothstep(0.3, 0.85, l)) + 0.45*smoothstep(0.85, 1.0, l) + 0.8*smoothstep(0.35, 0.1, length(d - vec2(-0.3, 0.4))); }
        if (m >= 1.0) discard; o = vec4(textureLod(uFilm, 1.0 - abs(1.0 - q), 0.0).rgb*shade, 1); return;
      }
      vec3 rd = cameraRay(uv), c = mix(mix(DEEP, MID, smoothstep(-0.50, 0.14, rd.y)), TOP, smoothstep(0.06, 0.62, rd.y)) + 0.7*TOP*smoothstep(0.55, 0.80, rd.y);
      float s = max(dot(rd, uSun), 0.0), beam = 0.0; c += HAZE*(0.30*s*s*s*s + 1.6*pow(s, 18.0)); vec2 away = normalize(uSun.xz), side = vec2(-away.y, away.x);
      // From each point up its sunbeam to the surface, whose pattern is drawn out into curtains.
      for (int i = 0; i < 36; i++){
        float t = 0.8 + 0.3*float(i); vec3 p = uEye + rd*t; vec2 top = p.xz - uSun.xz/uSun.y*p.y;
        beam += (textureLod(uRipples, vec2(dot(top, side), 0.22*dot(top, away))*uShafts, 2.0).r - 0.62)*exp(-0.15*t); }
      beam *= 1.9; c = c*exp(0.10*beam) + 0.05*HAZE*max(beam, 0.0)*s*s*s;
      // The air we took down with us: a cloud that tears open, and in it bubbles from spray to fists, which streak past at first.
      if (uTorn < 0.9){
        vec4 f = shreds(rd, uCamZ, 0.1*uAge, vec3(0, -0.2*uAge, 0), 0.0009); vec2 v = (uv - 0.5)*vec2(uAspect, 1.0); float rush = exp(-7.0*uAge);
        v.y = v.y/(1.0 + 1.6*rush) - 0.9*(1.0 - rush) - 0.4*uAge;
        float light = max(0.5*froth(v*3.4 + 0.3, 0.45, 0.75, 1u), 0.8*froth(v*9.5, 0.75, 0.3 + 0.4*rush, 2u));
        light = max(max(light, froth(v*22.0, 1.0, 0.25 + 0.5*rush, 3u)), 0.75*smoothstep(0.62, 0.84, textureLod(uMist, vec3(v*8.0, uAge), 0.0).g));
        f.rgb *= mix(MID, vec3(0.42, 0.95, 0.98), smoothstep(-0.2, 1.1, uv.y))*(0.62 + 1.3*light); c = c*(1.0 - f.a) + f.rgb; }
      o = vec4(c*mix(0.45, 1.0, smoothstep(0.0, 0.05, -e)), 1);
    }`);
  // Bubbles of air round the lens, 1 to 24 mm across and sharp in the middle distance: swarms of
  // small ones, and single big ones. The first go down with us, then all rise past.
  P.bubbles = E.program('land.bubbles', `
    #include <common>
    #include <camera>
    uniform float uAge, uAspect; out vec2 q, at; flat out vec4 look;
    void main(){
      bool big = gl_InstanceID % 12 == 0; vec4 h = hash4(uint(gl_InstanceID) + 31u), g = hash4(uint(gl_InstanceID) + 9000u),
        s = hash4(uint(gl_InstanceID % 29) + 500u);
      float born = 0.7*(big ? h.x*h.x : s.w*s.w + 0.12*h.x), age = uAge - born, R = big ? 0.0015*exp2(3.0*g.x*g.x) : 0.0006*exp2(2.0*g.x*g.x),
        v = big ? 0.34 : 0.20 + 0.1*g.z;
      // c: where in the picture it starts, -1 to 1 from edge to edge.
      float z = big ? 0.14 + 2.4*g.y*g.y : 0.45 + 2.2*s.z + 0.5*g.y, tall = length(uCamY);
      vec2 c = big ? h.yz*2.0 - 1.0 : s.xy*2.4 - 1.2 + 0.75*(h.yz - 0.5)*(0.5 + g.w);
      vec3 X = normalize(uCamX), F = normalize(vec3(uCamZ.x, 0, uCamZ.z)), p = F*z + X*c.x*z*tall*uAspect*1.1;
      p.y += (c.y*1.2 - 0.45)*z*tall + v*age + 0.8*age*age;
      p += (big ? 0.010 : 0.035)*sin(age*vec3(9.0, 7.0, 8.0) + (big ? h.w : s.w)*TAU + p*5.0); float d = max(dot(p, uCamZ), 0.05);
      c = vec2(dot(p, X)/uAspect, dot(p, normalize(uCamY)))/(d*tall);
      float sharp = R/(d*tall), blur = 0.040*abs(1.0/d - 0.9), r = sqrt(sharp*sharp + blur*blur) + 0.0015, smear = 0.003*(v + 1.6*age)/(d*tall);
      q = vec2(gl_VertexID & 1, gl_VertexID >> 1)*2.0 - 1.0; look = vec4(clamp(blur/r, 0.12, 1.0), min(sharp/r, 1.0)*r/(r + smear), exp(-0.35*d), h.w);
      gl_Position = age > 0.0 && d > 0.1 ? vec4(c + q*vec2(r/uAspect, r + smear), 0, 1) : vec4(2, 2, 2, 1); at = gl_Position.xy*0.5 + 0.5;
    }`, `
    #include <common>
    uniform float uTime;
    #include <land-line>
    in vec2 q, at; flat in vec4 look; out vec4 o;
    void main(){
      float r = length(q), soft = look.x; if (r > 1.0 || above(at) > 0.0) discard;
      float body = smoothstep(1.0, 1.0 - 0.9*soft, r), rim = body*mix(smoothstep(0.45, 0.95, r), 0.45 + 0.35*r, soft);
      float glint = (1.0 - soft)*smoothstep(0.4, 0.1, length(q - vec2(-0.35, 0.45)));
      vec3 c = vec3(0.36, 1.05, 1.10)*rim*(0.40 + 0.35*q.y + 0.55*q.y*q.y) + vec3(1.0, 1.4, 1.4)*glint; o = vec4(c*look.z, 0.35*body)*look.y; }`);
  // For the checks: fills the height map with a paraboloid, then sends rays at it with the marcher that draws the film.
  P.probe = E.shader('land.probe', `
    #include <land>
    #include <land-march>
    in vec2 uv; out vec4 o; uniform float uBowl; uniform vec3 uFrom;
    void main(){
      vec2 q = uv*SIZE - 0.5*SIZE; if (uBowl > 0.0){ o = vec4(uBowl*dot(q, q), 0, 0, 1); return; }
      float a = uv.x*TAU, b = -0.02 - 0.9*uv.y; vec3 rd = vec3(cos(a)*cos(b), sin(b), sin(a)*cos(b));
      o = vec4(march(uFrom, rd, 1.0, 60000.0, 1e-7, 256), rd); }`);

  /* ── the act ───────────────────────────────────────────────────────────── */
  const BASE = {
    size: SIZE, seed: 1, n: 512, uplift: 1, rain: 1, creep: 0.004, debris: 5, beds: 0.5, floor: -1e9,
    dt: YEARS / 256, steps: 256, keys: KEYS,
    fine: [[1024, 16, 2500], [2048, 12, 1200]].slice(0, GRID / 1024),  // finer meshes: nodes, steps, years per step
  };
  const VEIL = [0.62, 0.58, 0.54];                                     // explore opens out of a thin mist
  const LIVE = KEYS, RATE = 2.2;                                       // which layer of R.keys holds the land the viewer steers; typical uplift, mm/yr
  const REACH = 2600;                                                  // how far away single trees are drawn, m
  const R = {}, U = {};                                                // textures and targets; uniforms that most passes share
  let home, land;                                                      // the land of the film, and the one on show
  // What one frame leaves for the next.
  const carry = {
    told: {},                                                          // values seen by changed()
    carved: 0, open: 0,                                                // share of the fine relief on show; how far the cloud has opened
    moving: 0, fresh: 0,                                               // frames until the shape and the light have settled
    turn: 0,                                                           // whose turn it is in the light
    clock: 0,                                                          // time of the frame
    past: null, seen: 0, strips: 0,                                    // its view matrix; frames, and strips of the storm, drawn since the last cut
  };
  const cut = () => Object.assign(carry, { past: null, seen: 0, strips: 0 });                  // the last picture is of no use to the next
  // Points that fill a pixel evenly, one after the other (Roberts' R2).
  const scatter = n => [(n * 0.7549) % 1 - 0.5, (n * 0.5698) % 1 - 0.5];
  // Has any of these values changed since the last time we asked?
  const changed = (name, ...v) => { const k = v.join(); if (carry.told[name] === k) return false; carry.told[name] = k; return true; };

  // A whole history, from bare ground to the present day. Frames of it arrive while the worker is still busy.
  const grow = seed => {
    const L = { seed, keys: [], rivers: [], now: null };
    const all = new Promise(ok => {
      L.ready = E.work(evolve, { ...BASE, seed }, [], m => { L.keys[m.key] = m; if (L === land) load(); if (m.key === KEYS - 1) ok(); }).then(r => { L.fine = L.now = r; L.state = r.state; });
    });
    L.grown = Promise.race([all, L.ready]);                            // its history is complete, and the worker goes on to carve the present day
    return L;
  };
  const show = L => {
    land?.rivers.forEach(m => m?.free()); if (L.fine) { L.now = L.fine; L.state = L.fine.state; }
    land = Object.assign(L, { rivers: [], loaded: 0, rows: 0, blend: 0, fade: false, base: KEYS - 1, years: YEARS, left: 0 }); carry.carved = 0;
  };
  const ribbons = ({ line, flow, area }) => line.length === 0 ? null : E.mesh({
    attrs: [{ data: line, size: 4, divisor: 1 }, { data: flow, size: 4, divisor: 1 }, { data: area, size: 2, divisor: 1 }],
    mode: 'strip', count: 4, instances: line.length / 4 });
  const packed = h => new Uint8Array(Uint16Array.from(h, y => clamp((y + 500) * 10, 0, 65535)).buffer);
  const layer = k => k === LIVE ? land.now : k === KEYS - 1 && land.fine || land.keys[k];      // what the worker has sent of a layer of R.keys
  const stale = k => { land.rivers[k]?.free(); land.rivers[k] = null; };
  // What the fine mesh adds to the smooth land, for h rows of the map.
  const extract = (y, h, uBlend) => {
    E.pass(P.keys, { uKeys: R.keys, uPrev: R.now.r, uK: Array(4).fill(land.base), uW: [1, 0, 0, 0], uFollow: 1 }, R.now.w);
    E.pass(P.extract, { uNow: R.now.w, uRaw: R.raw, uRow: y, uBlend }, R.detail, { blend: 'alpha', viewport: [0, y, GRID, h] }); carry.told.shape = null;
  };
  // Moves finished work to the GPU, about a megabyte at a time.
  const load = () => {
    const L = land, k = L.keys[L.loaded];
    if (k) {
      if (k.beds) { R.beds.upload(Uint8Array.from(k.beds, b => 255 * clamp(0.5 - 0.8 * b))); R.beds.mip(); }
      R.keys.upload(packed(k.height), { z: L.loaded++, d: 1 }); return;
    }
    if (!L.now || L.loaded < KEYS) return;
    if (L.rows < GRID) {                                               // the relief of a new land goes up strip by strip; an older one fades into it later
      const y = L.rows, h = 128, rows = L.now.height.subarray(y * GRID, (y + h) * GRID);
      if (y === 0) { L.fade = carry.carved > 0; R.raw?.free(); R.raw = E.tex({ w: GRID, h: L.fade ? GRID : h, fmt: 'r32f', filter: 'nearest' }); }
      R.raw.upload(rows, { y: L.fade ? y : 0, h }); if (!L.fade) extract(y, h, 1);
      L.rows += h; if (L.rows === GRID) { L.blend = L.fade ? 40 : 0; stale(L.base); carry.told.shape = null; }
    } else if (L.blend) extract(0, GRID, --L.blend ? 0.15 : 1);
    if (L.rows === GRID && !L.blend) { R.raw?.free(); R.raw = null; }
  };
  // Explore: the simulation goes on from where it stopped under the viewer's uplift and rain, a few
  // steps at a time. Once it settles, the relief is carved again.
  const steer = async ({ uplift, rain }) => {
    const L = land, rest = --L.left === 0; L.busy = true;
    const r = await E.work(evolve, {
      ...BASE, seed: L.seed, from: L.state, uplift: uplift / RATE, rain, floor: -140, steps: rest ? 0 : 6, keys: 0, fine: rest ? BASE.fine : [] });
    L.busy = false; if (L !== land || (rest && L.left)) return;
    L.now = r; L.state = r.state; if (rest) { L.rows = 0; return; }
    L.years += 6 * BASE.dt; L.base = LIVE; L.rows = GRID; carry.told.pile = null;
    R.keys.upload(packed(r.height), { z: LIVE, d: 1 }); stale(LIVE);
  };

  // Everything that follows from the shape of the land: `layers` of the history blended by `weights`, `rivers`, a list of [layer, width], and the share that
  // two frames have in its lakes.
  const shape = (layers, weights, follow, rivers, uShare) => {
    const top = 40 + 1.02 * Math.max(...layers.map(k => layer(k).top));
    U.uTop = carry.past ? Math.max(top, lerp(U.uTop, top, 0.05)) : top;  // what no ray need look above. Sinks slowly, but starts afresh after a cut
    U.uPeak = 160 + 1.02 * layers.reduce((sum, k, i) => sum + weights[i] * layer(k).top, 0);                 // the highest peak now. The other moves in steps
    E.pass(P.keys, { uKeys: R.keys, uPrev: R.now.r, uK: layers, uW: weights, uFollow: follow }, R.now.w); R.now.swap();
    E.begin(R.flow, { clear: [1e3, 0, 0, 0], depth: 'on' });           // no river: 1 km away
    land.rivers.forEach((m, k) => { if (!rivers.some(r => r[0] === k)) stale(k); });           // the meshes of all layers would fill 13 MB
    rivers.forEach(([k, uGrow], i) => {
      if (!uGrow || k !== LIVE && k >= land.loaded) return;
      const mesh = land.rivers[k] ||= ribbons(layer(k)), u = { uGrow, uRoom: lerp(45, 4, smooth(900, 2200, U.uPeak)), uRank: 0.3 * i, uNow: R.now.r };
      if (mesh) for (const uShift of [[0, 0], [1, 0], [0, 1], [1, 1]]) { P.rivers.use({ ...u, uShift }); mesh.raw(); }
    });
    E.pass(P.height, { uNow: R.now.r, uDetail: R.detail, uFlow: R.flow, uCarved: carry.carved }, R.h); pyramid();
    if (U.uPeak < 2200) {
      const gl = E.gl; E.begin(R.flow); gl.colorMask(false, false, false, true); P.lakes.use({ uLakes: R.lakes, uShare });
      gl.bindVertexArray(E.emptyVAO); gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  };
  const pyramid = () => {
    const gl = E.gl, tex = gl.TEXTURE_2D;
    const levels = (a, b) => {
      gl.bindTexture(tex, R.tall.id); gl.texParameteri(tex, gl.TEXTURE_BASE_LEVEL, a); gl.texParameteri(tex, gl.TEXTURE_MAX_LEVEL, b);
    };
    E.pass(P.tall0, { src: R.h }, R.steps[0]);
    for (let q = 1; q < LEVELS; q++) { levels(q - 1, q - 1); E.pass(P.tall, { src: R.tall }, R.steps[q]); }
    levels(0, LEVELS - 1);
  };
  const cast = (uH, sweep, out, az, el) => {
    E.pass(P.spread, { uH }, sweep.w); sweep.swap();
    for (let d = SIZE / out.w; d < SIZE; d *= 4) {
      const drop = [d * Math.tan(el + 0.005), d * Math.tan(el - 0.005)];
      E.pass(P.sweep, { src: sweep.r, shift: [Math.sin(az) * d / SIZE, -Math.cos(az) * d / SIZE], drop }, sweep.w); sweep.swap();
    }
    E.pass(P.shade, { src: sweep.r, uH, uPile: R.pile, uSunk: U.uSunk }, out);
  };
  // Light that follows from the shape and the Sun. The slow parts take turns: four quarters of the horizon, and between them the sky and the sunlit ground.
  const relight = (az, el) => {
    cast(R.h, R.sweep, R.shade, az, el);
    const { turn } = carry;
    if (turn % 2) {
      E.pass(P.light, U, R.light, { viewport: [0, 0, 64, 1] });
      if (turn % 4 === 1) { E.pass(P.sky, U, R.sky); E.pass(P.dome, U, R.light, { viewport: [0, 1, 64, 1] }); }
      E.pass(P.lit, U, R.lit);
    } else {
      E.pass(P.ambient, { ...U, uTurn: turn / 2 }, R.amb.w, { blend: 'add', clear: turn === 0 });
      if (turn === 6) { R.amb.swap(); U.uAmb = R.amb.r; }
    }
    carry.turn = (turn + 1) % 8; carry.fresh = Math.max(carry.fresh - 1, 0); carry.told.lit = true;
  };
  const ground = (x, z) => {                                           // coarse height of the ground, for keeping the camera out of it
    const h = (land.base === LIVE ? land.now : land.keys[land.loaded - 1])?.height; if (!h) return 0;
    const n = Math.sqrt(h.length), i = Math.floor(x / SIZE * n) & (n - 1), j = Math.floor(z / SIZE * n) & (n - 1); return h[j * n + i];
  };
  // Share of the history that has passed, 0..1.
  const ageAt = (s, c) => s.free ? c.age * 1e6 / YEARS : smooth(1, 15, s.t) ** 0.8, steered = s => s.free && land.base === LIVE && !land.look;

  // The camera flies over the new-born land, down the valley, along the river, out over the lake and in: where it is, and where it looks. It dives while the
  // music gathers; the whole orchestra comes in at 16 s. From 18 s it stays below 1 km/s: any faster, and the ribs of the sunlit slope would flicker.
  const track = path([
    [-1.5, [16300, 3800, 31900]], [2, [15950, 3650, 31400]], [5, [15500, 3050, 30500]], [8, [14950, 2520, 29500]], [11, [14350, 2330, 28350]],
    [13.4, [13700, 2250, 27000]], [16, [12800, 1850, 23900]], [17.7, [12230, 1200, 22150]],
    [19.8, [11750, 700, 20700]], [22, [11560, 340, 19250]], [24, [11640, 200, 18150]], [26, [11920, 110, 17150]], [28, [12250, 40, 16450]],
    [28.8, [12360, 22.9, 16246]], [29.3, [12411, 16.4, 16158]], [29.75, [12440, 11.4, 16108]], [30.1, [12454, 6.6, 16084]], [30.25, [12458, 3.7, 16077]],
    [30.38, [12461, 1.05, 16072]], [30.5, [12463, 0, 16069]], [30.62, [12464, -0.75, 16067]], [31, [12466, -2, 16063]]]);
  const gaze = path([
    [-1.5, [11200, 0, 17500]], [3, [11200, 0, 17500]], [13.4, [11200, 0, 17000]], [16, [11250, 0, 16700]], [19.6, [11750, 90, 15300]],
    [22, [12800, 240, 12900]], [24, [14700, 360, 10400]], [26, [15900, 430, 7900]], [28, [16900, 520, 6700]], [28.8, [15850, 250, 8785]],
    [29.3, [14930, -25, 10710]], [29.75, [13350, -161, 14110]], [30.1, [12810, -157, 15280]], [30.3, [12690, -151, 15545]], [30.5, [12620, -137, 15705]]]);
  const lens = path([[-1.5, 50], [4.4, 50], [9, 44], [16, 44], [20.8, 50], [28, 42], [30.5, 50]]);         // height of the picture, degrees
  const CONTACT = 30.4;                                                                                    // when the water touches the lens
  const gust = path([[-1.5, 5500], [1, 7000], [4, 14400], [13.5, 48600], [17.5, 57600]]);                  // how far the wind has carried the clouds, m
  const ahead = path([[1.5, -6000], [3.5, 3000], [4.6, 14000], [5.6, 40000], [6.6, 120000]]);              // how far ahead of us the rain cloud ends, m
  const cloudTorn = path([[-0.5, 0.42], [-0.1, 0.46], [0.5, 0.72], [1.2, 0.95]]);                          // how far the cloud has opened round us
  const foamTorn = path([[30.45, 0.36], [30.7, 0.49], [31, 0.62], [31.35, 0.9]]);                          // and, after the plunge, the foam

  /* ── checks ────────────────────────────────────────────────────────────── */
  // A uniform block of land that drains to one straight edge, run by the same worker for 20 million
  // years, until it stops changing. What theory says of it is exact.
  const LAB = { ...BASE, seed: 3, n: 256, dt: 1e5, steps: 200, keys: 0, creep: 0, debris: 0, beds: 0, fine: [], block: true }, CELL = (SIZE / LAB.n) ** 2;
  const BLOCK = 'Laboratory block (uniform rock, no landslides)', labs = {};
  const steady = (seed = LAB.seed) => labs[seed] ||= E.work(evolve, { ...LAB, seed }).then(({ A, rcv, reach, state }) => {
    const { h } = state, N = h.length, up = Uint32Array.from(h, (_, i) => i).sort((p, q) => h[p] - h[q]);
    const tau = new Float64Array(N), run = new Float64Array(N);        // how long a change at the outlet takes to get here; length of the longest stream above
    for (const i of up) if (rcv[i] !== i) tau[i] = tau[rcv[i]] + reach[i] / (1e-5 * Math.sqrt(A[i]));
    for (let k = N - 1; k >= 0; k--) { const i = up[k], r = rcv[i]; if (r !== i) run[r] = Math.max(run[r], run[i] + reach[i]); }
    return { A, rcv, reach, state, h, N, tau, run };
  });
  // Exponent b of the best fit g ∝ fᵇ over all nodes that drain more than `cells`.
  const exponent = ({ A, rcv, N }, f, g, cells) => {
    let n = 0, x = 0, y = 0, xx = 0, xy = 0;
    for (let i = 0; i < N; i++) {
      if (rcv[i] === i || A[i] <= cells * CELL) continue;
      const p = Math.log(f(i)), q = Math.log(g(i)); n++; x += p; y += q; xx += p * p; xy += p * q;
    }
    return (n * xy - x * y) / (n * xx - x * x);
  };
  const tests = [
    {
      name: `${BLOCK}: slope of rivers falls as a power of drainage area`, expect: 0.5, tol: 0.01,
      source: 'Flint’s law; the stream-power equation gives exactly m/n = 0.5 (Whipple & Tucker 1999). '
        + 'After 20 million years the last divides still shift a little: 1 %',
      async run() { const L = await steady(); return -exponent(L, i => L.A[i], i => (L.h[i] - L.h[L.rcv[i]]) / L.reach[i], 10); },
    }, {
      name: `${BLOCK}: erosion rate ÷ uplift rate once it is steady`, expect: 1, tol: 0.005,
      source: 'conservation of mass; 0.5 % for the divides that still shift',
      async run() {
        const L = await steady(), next = await E.work(evolve, { ...LAB, from: L.state, steps: 1 }); let lost = 0, n = 0;
        for (let i = 0; i < L.N; i++) if (L.rcv[i] !== i) { lost += L.h[i] + 1e-3 * LAB.dt - next.state.h[i]; n++; }
        return lost / n / (1e-3 * LAB.dt);
      },
    }, {
      name: `${BLOCK}: uplift doubles; ground gained while the change climbs the rivers ÷ prediction`, expect: 1, tol: 0.02,
      source: 'kinematic wave of speed K√A, solved along each river (Rosenbloom & Anderson 1994). Steps in time blur its front over a few nodes: 2 %',
      async run() {
        const L = await steady(), big = i => L.rcv[i] !== i && L.A[i] > 30 * CELL; let last = 0, got = 0, want = 0;
        for (let i = 0; i < L.N; i++) if (big(i)) last = Math.max(last, L.tau[i]);
        const then = await E.work(evolve, { ...LAB, from: L.state, uplift: 2, dt: last / 400, steps: 200 });      // half-way to the furthest spring
        for (let i = 0; i < L.N; i++) if (big(i)) { got += then.state.h[i] - L.h[i]; want += 1e-3 * Math.min(last / 2, L.tau[i]); }
        return got / want;
      },
    }, {
      name: `Hack’s law, mean of four laboratory blocks: stream length grows as basin area to the power`, expect: 0.585, abs: 0.015,
      source: 'measured in nature: 0.57 to 0.60 (Hack 1957; Rigon et al. 1996), which sets the tolerance; single blocks scatter from 0.56 to 0.60',
      async run() {
        const all = await Promise.all([3, 4, 5, 6].map(steady));
        return all.reduce((s, L) => s + exponent(L, i => L.A[i], i => L.run[i], 50) / all.length, 0);
      },
    }, {
      name: `${BLOCK}: rain that leaves through the outlets ÷ rain that fell`, source: 'conservation of water', expect: 1, tol: 1e-9,
      async run() { const L = await steady(); let out = 0; for (let i = 0; i < L.N; i++) if (L.rcv[i] === i) out += L.A[i]; return out / (L.N * CELL); },
    }, {
      name: 'The land of the film, after 1.28 million years: erosion rate ÷ uplift rate', expect: 1, tol: 0.1,
      source: 'a mountain range stops growing when it wears down as fast as it rises (Willett & Brandon 2002); '
        + 'after 1.28 million years this one still settles, and its rock is uneven, which leaves it a few per cent away from that',
      async run() {
        await home.ready; const { state } = home.fine, { h, U, lake } = state; let lost = 0, gained = 0;
        const next = await E.work(evolve, { ...BASE, from: state, steps: 1, keys: 0, fine: [] });
        for (let i = 0; i < h.length; i++) if (!lake[i]) { gained += U[i] * BASE.dt; lost += h[i] + U[i] * BASE.dt - next.state.h[i]; }
        return lost / gained;
      },
    }, {
      name: 'Shadow of a long ridge: worst error of its upper edge', unit: 'm', expect: 0, abs: 0.5,
      source: 'geometry: the sunbeam that touches a cosine-shaped crest is a straight line. The test map has a point every 50 m, on slopes of up to 22°',
      async run() {
        // Ridges run along x + 2z = 0. s: distance across them, away from the Sun; m: fall of the beam per metre of it.
        const n = 512, d = SIZE / n, H = 750, az = 1.9, el = 0.2, k = TAU * Math.sqrt(5) / SIZE;
        const m = Math.tan(el) * Math.sqrt(5) / (Math.sin(az) - 2 * Math.cos(az)), touch = Math.asin(m / (H * k)) / k;
        const across = i => ((i % n + 0.5) + 2 * (Math.floor(i / n) + 0.5)) * d / Math.sqrt(5), hill = s => H + H * Math.cos(k * s);
        const uH = E.tex({ w: n, h: n, fmt: 'r32f', wrap: 'repeat', data: Float32Array.from({ length: n * n }, (_, i) => hill(across(i))) });
        const sweep = E.pair({ w: n, h: n, fmt: 'rg32f', wrap: 'repeat' }), out = E.target({ w: n, h: n, fmt: 'rgba16f' });
        cast(uH, sweep, out, az, el); const got = E.read(out); uH.free(); sweep.free(); out.free(); let worst = 0;
        for (let i = 0; i < n * n; i++) {
          const p = -across(i), s = p - Math.floor(p * k / TAU) * TAU / k, beam = hill(touch) - (s - touch) * m;
          if (s < touch + 2 * d || beam < hill(s) + 40) continue;      // 40 m down both limbs of the Sun are hidden
          worst = Math.max(worst, Math.abs(hill(s) + (got[i * 4 + 1] + got[i * 4 + 2]) / 2 - beam));
        }
        return worst;
      },
    }, {
      name: 'Ray against a paraboloid of ground: worst error in distance over 4,096 rays', unit: 'm', expect: 0, abs: 0.1,
      source: 'roots of the quadratic, in double precision; the shader works in single precision, on coordinates of up to 25,600 m',
      async run() {
        const eye = [9000, 700, 15000], n = 64, out = E.target({ w: n, h: n, fmt: 'rgba32f' }), bend = 1e-5, x = eye[0] - SIZE / 2, z = eye[2] - SIZE / 2;
        let worst = 0;
        E.pass(P.probe, { uBowl: bend }, R.h); pyramid(); E.pass(P.probe, { uBowl: 0, uH: R.h, uTall: R.tall, uFrom: eye }, out);
        const got = E.read(out), { climate, age } = carry.told; out.free();
        carry.told = { climate, age }; carry.moving = 2;               // the land is put back with the next frame, not worn down anew
        for (let k = 0; k < n * n; k++) {
          const [t, a, b, c] = got.subarray(k * 4, k * 4 + 4);
          const A = bend * (a * a + c * c), B = 2 * bend * (x * a + z * c) - b, C = bend * (x * x + z * z) - eye[1];
          worst = Math.max(worst, Math.abs(t - (-B + Math.sqrt(B * B - 4 * A * C)) / (2 * A)));
        }
        return worst;
      },
    },
  ];

  // The grade in which the next act begins.
  const NEXT = { exposure: 1.03, contrast: 1.1, sat: 1.15, tone: 0, bloom: 0.1, vignette: 0.3, ca: 0.0005 };
  const scene = {
    years: 0,                                                          // of rain so far, on show in the film
    controls: [
      { id: 'height', label: 'Sun height', min: 2, max: 40, step: 0.5, value: 6, unit: '°' },
      { id: 'azimuth', label: 'Sun direction', min: 0, max: 360, step: 1, value: 230, unit: '°' },
      { id: 'uplift', label: 'Uplift', min: 0, max: 8, step: 0.1, value: RATE, unit: 'mm/yr' },
      { id: 'rain', label: 'Rain', min: 0.2, max: 5, step: 0.05, value: 1, unit: '×' },
      { id: 'snow', label: 'Snow line', min: 600, max: 3200, step: 10, value: 1700, unit: 'm' },
      { id: 'age', label: 'Age in the film', min: 0, max: YEARS / 1e6, step: 0.01, value: YEARS / 1e6, unit: 'Myr' },
    ],
    actions: [
      { id: 'flood', get label() { return scene.c.rain > 1 ? 'The old rain' : 'Four times the rain'; }, run() { scene.c.rain = scene.c.rain > 1 ? 1 : 4; } },
      { id: 'new', label: 'New land', run() { show(grow(land.seed + 1)); } },
    ],
    about: {
      title: 'Rain', eq: '∂h/∂t = U − K √A S,   S ≤ S_{max}',
      text: 'The ground rises at a rate U. Rain runs downhill, gathers, and cuts: where more water passes (drainage area A) and the bed is steeper '
        + '(slope S), rivers cut faster, and slopes that become too steep fail as landslides. Those two rules, run for 1.28 million years on 262,144 points, make '
        + 'the valleys, the ridges and the branching rivers. The last step carves the present day again on a finer mesh. Valleys and ravines down to about '
        + `${2 * SIZE / GRID} m are simulated. Finer furrows are drawn along the simulated slopes, and braids along the simulated rivers; while the years `
        + 'race past, every age already wears the small ravines of the present. The lakes of the young land stand where the simulation lets water '
        + 'collect, until a river has cut through the rim; the small pools between them are drawn. '
        + 'The cliffs show the hard and soft layers of rock that the rivers met. '
        + 'Where the land of the film rises, where its granite and its lake lie, was set by hand; “New land” shifts all of that. Raise the uplift or the '
        + 'rain and the simulation carries on from here under the new conditions.',
      refs: [
        'Braun & Willett 2013, A very efficient O(n), implicit and parallel method to solve the stream power equation',
        'Cordonnier, Bovy & Braun 2019, A versatile, linear complexity algorithm for flow routing in topographies with depressions',
        'Stock & Dietrich 2003, Valley incision by debris flows',
        'Tevs, Ihrke & Seidel 2008, Maximum mipmaps for fast, accurate, and scalable dynamic height field rendering'],
    },
    post: { tone: 1, bloom: 0.07, exposure: 1, ca: 0, vignette: 0.18, contrast: 1.10, sat: 1.08, grain: 0.018 },
    async *init() {
      const gl = E.gl, map = (n, fmt, o) => E.target({ w: n, h: n, fmt, wrap: 'repeat', ...o }), pair = (n, fmt) => E.pair({ w: n, h: n, fmt, wrap: 'repeat' });
      // The land: history, the moment on show, rivers, full-size height, fine relief, pyramid of maxima.
      R.keys = E.tex({ w: 512, h: 512, layers: KEYS + 1, fmt: 'rg8', filter: 'nearest' }); R.now = pair(512, 'rg32f');
      R.pile = E.tex({ w: 512, h: 512, fmt: 'rg32f', wrap: 'repeat' });
      R.beds = E.tex({ w: 1024, h: 1, fmt: 'r8', filter: 'mip', wrap: 'repeat' }); U.uSunk = [0, 0];
      R.lakes = E.tex({ w: 512, h: 512, fmt: 'rg8', wrap: 'repeat' });
      R.flow = map(1024, 'rgba16f', { depth: true }); R.h = map(GRID, 'r32f'); R.detail = map(GRID, 'rg16f');
      R.tall = E.tex({ w: GRID / 2, h: GRID / 2, fmt: 'r32f', filter: 'mip', wrap: 'repeat' });
      R.steps = Array.from({ length: LEVELS }, (_, k) => {               // one target per level of the pyramid
        const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, R.tall.id, k);
        return { f, w: GRID / 2 >> k, h: GRID / 2 >> k };
      });
      // Its light: shadows, skylight, sunlit ground; the sky, sunlight by altitude, mean of the sky.
      R.sweep = pair(1024, 'rg32f'); R.shade = map(1024, 'rgba16f'); R.amb = pair(E.q > 1 ? 512 : 256, 'rgba16f'); R.lit = map(E.q > 1 ? 1024 : 512, 'rgba16f');
      R.sky = map(256, 'rgba16f', { h: 128 }); R.light = E.target({ w: 64, h: 2, fmt: 'rgba16f' });
      R.strip = E.target({ w: BACK[0] / 8, h: BACK[1], fmt: 'rgba16f' }); R.storm = E.pair({ w: BACK[0], h: BACK[1], fmt: 'rgba16f' });
      R.tile = map(512, 'rgba8', { filter: 'mip' }); E.pass(P.tile, {}, R.tile); R.tile.t.mip();
      R.grove = E.target({ w: PLOT, h: PLOT, fmt: ['rgba32f', 'rgba16f'], filter: 'nearest' });
      R.ripples = E.target({ w: 256, h: 256, fmt: 'r16f', filter: 'mip', wrap: 'repeat' });
      R.mist = E.tex({ w: 64, h: 64, d: 64, fmt: 'rg8', wrap: 'repeat' });
      for (let z = 0; z < 64; z += 8) { const f = E.layerTarget(R.mist, z, 8); E.pass(P.mist, { uFirst: z }, f); gl.deleteFramebuffer(f.f); }
      Object.assign(U, E.atmosphere(), {
        uH: R.h, uTall: R.tall, uFlow: R.flow, uShade: R.shade, uAmb: R.amb.r, uLit: R.lit, uSky: R.sky, uLight: R.light, uBeds: R.beds,
        uTile: R.tile, uMist: R.mist, uBlue: E.blueNoise, uHaze: 4e-5 });
      this.rehearse(); show(home = grow(1)); yield 0.9;
      this.soon = home.grown; this.later = home.ready;                 // until its history is complete there is nothing but mist to rehearse
    },
    resize(W, H) {
      for (const k of ['first', 'twin', 'scout', 'air', 'haze', 'shot', 'film']) R[k]?.free();
      const w = Math.ceil(W * SCALE), h = Math.ceil(H * SCALE);
      const part = (n, fmt, depth) => E.target({ w: Math.ceil(w / n), h: Math.ceil(h / n), fmt, filter: 'nearest', depth });
      R.first = part(1, ['rg32f', 'rgba8'], true); R.twin = part(E.q > 2 ? 1 : 2, ['rg32f', 'rgba8'], true); R.scout = part(4, 'r16f');
      R.haze = part(AIR, 'rgba16f'); R.air = E.pair({ w: R.haze.w, h: R.haze.h, fmt: ['rgba16f', 'r16f'] });
      R.shot = part(1, 'rgba16f'); R.film = E.pair({ w: W, h: H, fmt: 'rgba16f' }); cut();
    },
    // The loading page plays the moment at 16 s. This draws the rest once, so that the cloud, the relief that comes last and the plunge need not wait for
    // the driver.
    rehearse() {
      const W = 64, H = 28, out = E.target({ w: W, h: H, fmt: 'rgba16f' }), cam = E.camera({ eye: [0, 1, 0], target: [0, 1, -1] }, W, H);
      for (const blend of [undefined, 'premul']) E.pass(P.cloud, { ...U, ...cam.u, uWhite: VEIL, uTorn: 0.5, uWay: 0, uShut: 0 }, out, { blend });
      E.pass(P.extract, { uNow: R.now.r, uRaw: R.pile, uRow: 0, uBlend: 0 }, R.detail, { blend: 'alpha', viewport: [0, 0, 1, 1] });
      this.resize(W, H); this.dive(out, { t: CONTACT, W, H }); out.free();
    },
    enter({ free }) {
      if (!free && (land !== home || land.base === LIVE)) show(home);
      const c = this.c; changed('climate', c.uplift, c.rain); cut(); carry.open = 0; carry.moving = 2;
    },
    edited() { carry.moving = 2; },                                    // in the editor: what was worked out with the old shaders is worked out again

    view(s) {
      if (!s.free) { const eye = track(s.t), target = gaze(s.t); return { eye: E.orbit(eye, target), target, fov: lens(s.t) }; }
      const target = [11900, 350, 19500], eye = E.orbit(V.add(target, V.rot([1850, 2900, 7800], [0, 1, 0], 0.25 * Math.sin(s.t * 0.05))), target);
      eye[1] = Math.max(eye[1], Math.max(0, ground(eye[0], eye[2])) + 60); return { eye, target, fov: 44 };
    },
    // Shows the right moment of the history. Returns 1 if the land has moved since the last frame.
    raise(s) {
      const { t, dt, free } = s, live = steered(s), n = land.loaded, last = i => clamp(i, 0, n - 1);
      const age = ageAt(s, this.c) * (KEYS - 1), at = Math.min(age, n - 1), k = clamp(Math.floor(at), 0, Math.max(n - 2, 0)), f = at - k;    // frames
      if (n > Math.min(KEYS - 1, age + 3)) carry.open = Math.min(1, carry.open + dt / (free ? 0.7 : 2));     // the cloud waits until the worker has got so far
      const carve = land.rows === GRID ? 1 : 0;
      carry.carved = free || t > 1 ? carry.carved + (carve - carry.carved) * (1 - Math.exp(-dt * 3)) : carve;
      if (Math.abs(carve - carry.carved) < 0.003) carry.carved = carve;
      if (changed('shape', land.seed, at.toFixed(4), carry.carved.toFixed(3), live, land.years)) carry.moving = free ? 45 : 1;
      if (!carry.moving || !n) return 0;
      // The pile of rock sinks past a point as the ground rises through it. The layers repeat every
      // 1024/0.7 m, so whole repeats can be left out: small numbers are more exact.
      const { pile, lift } = land.keys[0], years = live ? 0 : at / (KEYS - 1) * YEARS, repeat = 1024 / 0.7; this.years = years;
      U.uSunk = [years, repeat * Math.round((4000 - 1.2e-3 * years) / repeat)];
      if (changed('pile', land.seed, live)) {
        const now = live ? land.state.P : pile;
        R.pile.upload(Float32Array.from({ length: 2 * now.length }, (_, i) => i % 2 === 0 ? now[i >> 1] : live ? 0 : lift[i >> 1]));
      }
      const catmullRom = [((-0.5 * f + 1) * f - 0.5) * f, (1.5 * f - 2.5) * f * f + 1, ((-1.5 * f + 2) * f + 0.5) * f, (0.5 * f - 0.5) * f * f];
      const layers = live ? Array(4).fill(LIVE) : [last(k - 1), last(k), last(k + 1), last(k + 2)], weights = live ? [1, 0, 0, 0] : catmullRom;
      const rivers = live ? [[LIVE, 1]] : f < 0.5 ? [[k, 1], [k + 1, 2 * f]] : [[k + 1, 1], [k, 2 - 2 * f]];   // where both flow, the first hides the second
      const lakes = live ? [] : [k, k + 1].map(i => land.keys[i]?.lakes);
      if (lakes[0] && changed('lakes', land.seed, k, n > k + 1)) {
        const both = new Uint8Array(2 << 18).fill(8);                  // 10 m above the water
        lakes.forEach((l, j) => { if (l) for (let i = 0; i < l.length; i++) both[2 * i + j] = l[i]; }); R.lakes.upload(both);
      }
      shape(layers, weights, free && carry.told.lit ? 1 - Math.exp(-dt * 14) : 1, rivers, lakes[0] ? [1 - f, f] : [-1, 0]);
      carry.moving--; carry.fresh = 16; return 1;
    },
    // A shower draws off with the Sun behind us and a rainbow before us; then the Sun swings round, low, and the years race past into a golden evening.
    // Every 100,000 of them there is an ice age: the snow line comes down by 600 m, and goes back to where it is today.
    weather(s, T) {
      const { t, free } = s, c = this.c, rad = Math.PI / 180, wind = gust(T), uGloom = 1 - smooth(3.6, 9, T), uSnow = free ? c.snow : 1700 - 300 * (1 - Math.cos(TAU * (YEARS - this.years) / 1e5));
      U.uVaried = free ? 0 : 1;
      const az = (free ? c.azimuth : lerp(161, 284, smooth(4.2, 7.2, T))) * rad, el = (free ? c.height : lerp(33.5, 10.5, smooth(3.9, 7.6, T))) * rad;
      Object.assign(U, {
        uSun: [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)], uTime: t, uFrame: s.frame, uWind: [wind, wind * 0.35], uGloom, uSnow,
        uShadows: [lerp(0.47, 0.56, smooth(3, 8, T)), 0.88 * (1 - smooth(4, 14, T))], uDeck: [ahead(T), 1.8 * smooth(3.7, 5.2, T)] });
      if (changed('sun', az, el, uGloom, uSnow)) carry.fresh = 16;
      const turns = !carry.told.lit ? 16 : s.frame % 2 ? Math.min(carry.fresh, 1) : 0;                         // the even frames are for the storm
      for (let i = 0; i < turns; i++) relight(az, el);
      // The eye adapts: to the dark of the rain and of the valley, and to the height of the Sun. A warm filter for the evening; from high up, a haze filter
      // that takes off part of the blue veil which the air lays over the ground. Inside the cloud the picture still has the grade of the act before.
      const vale = free ? 0 : pulse(18.2, 20.4, 23.5, 25.5, t);        // deep in the valley, where half the picture lies in shade
      const film = 1 + 0.15 * smooth(8, 16, t) + 0.55 * pulse(18.2, 21.3, 25.5, 28.5, t) + 0.12 * vale - 0.15 * smooth(29.5, 30.5, t);
      const warm = free ? 1 : 0.4 * smooth(0, 2, t) + 0.6 * smooth(5, 12, t) - smooth(28.5, 30.4, t);
      const haze = (1 - 0.8 * uGloom) * (free ? 1 : smooth(1.5, 4, t) * (1 - 0.6 * smooth(18.6, 21.8, t)) * (1 - smooth(29.5, 30.5, t)));
      const own = free ? 1 : smooth(-0.4, 0.5, t), wet = free ? 0 : pulse(0.5, 2, 6, 10, t);
      Object.assign(this.post, {
        exposure: lerp(1, 0.55 / (Math.sin(el) + 0.3) * (free ? 1 : 0.877 * film * (1.5 - 0.5 * smooth(3.4, 5.6, t))), own),
        contrast: lerp(1.34, 1.1 + 0.16 * wet - 0.09 * vale, own), sat: lerp(0.9, 1.08 + 0.04 * wet, own), tone: 1, bloom: 0.07, ca: 0, vignette: 0.18 * own,
        tint: [1 + 0.05 * warm, 1, 1 - 0.07 * warm], lift: [-0.014 * haze, -0.017 * haze, -0.025 * haze] });
      if (!free && t > CONTACT) for (const k in NEXT) this.post[k] = lerp(this.post[k], NEXT[k], smooth(CONTACT, 30.7, t));
      U.uWhite = free ? VEIL : E.MIST.map(x => 0.18 * (x / 0.18) ** (1.34 / this.post.contrast) / this.post.exposure);   // the same grey under either grade
    },
    // Draws the blocks of forest in view, nearest first, and their image in the lake. Trees closer than uClose have boughs.
    trees(cam, u, uClose) {
      const B = SIZE / 88, most = [0, 48, 128, 128][E.q]; if (!most) return;
      const list = [], n = Math.ceil(REACH / B), [ex, , ez] = cam.eye, i0 = Math.floor(ex / B), j0 = Math.floor(ez / B);
      const heading = Math.atan2(cam.fwd[2], cam.fwd[0]), half = Math.atan(Math.tan(cam.fov / 2) * cam.aspect) + 0.1;
      for (let j = j0 - n; j <= j0 + n; j++) for (let i = i0 - n; i <= i0 + n; i++) {
        const x = (i + 0.5) * B - ex, z = (j + 0.5) * B - ez, d = Math.hypot(x, z), off = Math.abs(Math.atan2(z, x) - heading);
        if (d < REACH + 200 && (d < 420 || Math.min(off, TAU - off) < half + 210 / d)) list.push([d, i, j]);
      }
      const near = list.sort((a, b) => a[0] - b[0]).slice(0, most), uBlock = new Int32Array(256);
      near.forEach(([, i, j], k) => { uBlock[k * 2] = i; uBlock[k * 2 + 1] = j; });
      const v = { ...u, uBlock, uReach: REACH }, how = { mode: 'strip', depth: 'on', instances: near.length * 1024 };
      E.points(P.trees, { ...v, uFlip: 1, uClose }, 4, R.first, how);
      if (u.uShore) E.points(P.trees, { ...v, uFlip: -1, uClose: 0 }, 4, R.twin, { ...how, clear: true });
      if (!uClose) return;
      const middle = V.add(cam.eye, V.mul(V.norm([cam.fwd[0], 0, cam.fwd[2]]), NEAR / 1.5)), site = x => Math.floor(x / SIZE * CELLS) - PLOT / 2;
      E.pass(P.grove, { ...u, uCorner: [site(middle[0]), site(middle[2])] }, R.grove);
      const g = { ...cam.u, uFoot: R.grove.tex[0], uLook: R.grove.tex[1] };
      E.points(P.boughs, g, BOUGHS * 6, R.first, { mode: 'triangles', depth: 'on', instances: PLOT * PLOT });
    },
    picture(out, s, T, uRise) {
      const { t, free } = s, view = this.view(s), { first, twin, haze, air, shot } = R, jitter = scatter(s.frame); view.eye[1] = Math.max(view.eye[1], 0.6);
      const cam = E.camera({ near: 4, far: 1e5, ...view }, shot.w, shot.h, jitter), uPx = 2 * Math.tan(cam.fov / 2) / shot.h, uPast = carry.past || cam.vpClean;
      const u = {
        ...U, ...cam.u, uPx, uFar: 60000, uTrees: REACH * uPx, uShore: E.q > 1 && view.eye[1] < 900 ? 1 : 0, uChop: free ? 0 : smooth(28.9, 30.1, t),
        uT: first.tex[0], uG: first.tex[1], uTwin: twin.tex[0], uTwinG: twin.tex[1],
        uRain: 1e-4 * (1 - smooth(4, 6.5, T)), uBow: pulse(0.7, 1.6, 4.2, 4.9, T), uFog: 6e-3 * smooth(5, 13, T) * lerp(0.2, 1, smooth(150, 900, U.uTop)),
        uShut: free ? 1 - smooth(0, 1, carry.open) : 0, uTorn: free ? 1 : cloudTorn(Math.min(t, 2 * carry.open - 0.5)),
        ...E.inCloud(t + 1.6) };
      const shut = u.uShut >= 1 || !free && Math.min(t, 2 * carry.open - 0.5) <= -0.5;
      // The storm: all its columns when the scene opens, but one strip at a time as long as the cloud hides it; later now and then.
      for (let i = carry.strips < 8 ? (shut ? 1 : 8 - carry.strips) : s.frame % (carry.fresh ? 4 : 8) ? 0 : 1; i > 0; i--) {
        const { strips, fresh } = carry, uTurn = strips % 8, uAll = strips < 8 ? 1 : 0;
        E.pass(P.storm, { ...u, uTurn, uAll, uShift: scatter(strips >> 3) }, R.strip);
        E.pass(P.weave, { uNew: R.strip, uOld: R.storm.r, uTurn, uFollow: !uAll && fresh ? 1 : 0, uKeep: uAll ? 0 : fresh ? 0.3 : 0.6 }, R.storm.w);
        R.storm.swap(); carry.strips++;
      }
      if (shut) { E.pass(P.cloud, u, out); return; }
      E.pass(P.scout, u, R.scout); E.pass(P.first, { ...u, uScout: R.scout }, first, { depth: 'on', clear: true });
      if (T > 10) this.trees(cam, u, free || t < CONTACT - 0.1 ? NEAR : 0);
      const uKeep = carry.past ? lerp(0.9, 0.6, Math.min(1, U.uGloom * 2)) : 0;                           // the clouds of the first seconds fly: a short memory
      E.pass(P.air, u, haze); E.pass(P.calm, { ...u, uAir: haze, uOld: air.r.tex[0], uOldT: air.r.tex[1], uPast, uKeep }, air.w); air.swap();
      E.pass(P.view, { ...u, uAir: air.r.tex[0], uStorm: R.storm.r }, shot);
      E.pass(P.settle, {
        ...cam.u, uJit: [0, 0], uShift: jitter, uNew: shot, uOld: R.film.r, uNow: R.now.r, uWas: R.now.w, uRise, uPast, uSize: [s.W, s.H],
        uKeep: Math.min(0.9, carry.seen / (carry.seen + 1)), uRough: Math.min(1, 3 * U.uGloom) }, R.film.w);
      R.film.swap(); E.pass(P.crisp, { src: R.film.r }, out); carry.past = cam.vpClean; carry.seen++;
      if (u.uShut > 0 || !free && t < 1.8) E.pass(P.cloud, u, out, { blend: 'premul' });
    },
    frame(out, s) {
      const { t, dt, free } = s, c = this.c, T = free ? 24 : t;        // explore stays in the evening
      for (let i = carry.open ? 1 : 4; i > 0; i--) load();
      if (Math.abs(t - carry.clock - dt) > 0.3) cut(); carry.clock = t;                                        // a jump along the timeline is a cut
      if (free) {                                                      // a change of climate sets the simulation going again; the age slider looks back
        if (land.state && changed('climate', c.uplift, c.rain)) land.left = 50;
        if (land.left && !land.busy) steer(c);
        if (changed('age', c.age)) land.look = c.age < YEARS / 1e6 - 1e-6;
      }
      if (!land.loaded && !carry.told.shape) { E.begin(out, { clear: [...free ? VEIL : E.MIST, 1] }); return; }
      const moved = this.raise(s); this.weather(s, T);
      if (free || t < CONTACT + 0.24) this.picture(out, s, T, moved);          // until the whole lens is under
      if (!free && t > CONTACT - 0.1) this.dive(out, s);
    },
    // Through the surface, and into the water of the next act: from 31 s this is where its camera stands, how it moves, and where its light comes from.
    dive(out, s) {
      const { t, W, H } = s, u = Math.max(t - 31, 0), age = t - CONTACT, up = [0, 1, 0];
      const az = -1.28 + 0.0207 * u * u, away = 6 - 0.686 * u ** 1.7, above = away * Math.sin(0.12), beside = away * Math.cos(0.12);
      const heading = [-Math.sin(az), 0, -Math.cos(az)], right = V.norm(V.cross(heading, up));
      const at = E.orbit(V.add(V.mul(heading, -beside), [0, above, 0]), [0, 0, 0]);
      // Before 31 s we still sink and look down, and the splash has shaken us.
      const eye = V.add(at, [0, 3 * Math.max(31 - t, 0) ** 2, 0]), target = V.add(eye, V.rot(V.mul(at, -1), right, -0.30 * (1 - smooth(30.5, 31, t))));
      const cam = E.camera({ eye, target, fov: 26, roll: 0.06 * Math.exp(-6 * age) * Math.sin(36 * age) }, W, H), lake = this.view(s);
      const uSun = V.norm(V.add(V.add(V.mul(heading, 0.75), [0, 0.62, 0]), V.mul(right, 0.10 - 0.0416 * u * u)));
      const uAcross = V.norm(V.cross(V.sub(lake.target, lake.eye), up));
      const v = { ...cam.u, uSun, uTime: t, uAge: age, uAspect: W / H, uChop: 1, uLens: lake.eye, uAcross };
      E.pass(P.ripples, { uTime: t - 32 }, R.ripples); R.ripples.t.mip();
      const uTorn = foamTorn(t), uShafts = 0.62 - 0.0515 * u * u;
      E.pass(P.under, { ...v, uMist: R.mist, uFilm: R.film.r, uRipples: R.ripples, uShafts, uTorn }, out);
      E.points(P.bubbles, v, 4, out, { mode: 'strip', instances: E.q > 1 ? 5000 : 1500, blend: 'premul' });
    },
    facts(s) {                                                         // of what is on show, which may be less than what was asked for
      if (!land.loaded) return ['simulating the first rain'];
      const n = x => Math.round(x).toLocaleString('en-GB'), live = steered(s);
      const at = Math.min(ageAt(s, this.c) * (KEYS - 1), land.loaded - 1), i = Math.floor(at);
      const years = live ? land.years : at / (KEYS - 1) * YEARS, carved = !live && land.rows === GRID ? `, carved to ${n(GRID)} × ${n(GRID)}` : '';
      const last = live ? 1 : land.fine ? smooth(0.9 * (KEYS - 1), KEYS - 1, at) : 0, a = land.keys[i], b = land.keys[Math.min(i + 1, land.loaded - 1)];
      const now = k => lerp(live ? 0 : lerp(a[k], b[k], at - i), last && land.now[k], last);                // between two frames, and at last on the finer mesh
      return [
        `${years < 500 ? 0 : n(years / 1000) + ',000'} years of rain`, `512 × 512 points${carved}`,
        `highest peak ${n(now('top'))} m above the lake`, `${n(now('total') / 1000)} km of rivers that drain more than 2 km²`];
    },
    tests,
  };
  return scene;
});
