/* ─────────────────────────────────────────────────────────────────────────────
   OVERLAY — the words, the numbers and the one thin line drawn over the film.
   A pure function of film time on a 2D canvas, so the page and an exported
   video show exactly the same thing:  E.overlay(ctx, width, height, T, options)
   ───────────────────────────────────────────────────────────────────────────── */
E.overlay = (() => {
  const SANS = '"Helvetica Neue", Inter, "Segoe UI", Arial, sans-serif';
  const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
  const ink = a => `rgba(244,239,230,${a.toFixed(3)})`;
  const sizes = Object.values(E.SCRIPT).flatMap(s => s.scale || []);    // powers of ten of a metre
  const TOP = Math.max(...sizes), BOTTOM = Math.min(...sizes);
  const actAt = T => Math.max(0, E.TIMELINE.findLastIndex(g => T >= g.t0)), scriptOf = g => E.SCRIPT[g.part || g.id];

  /* ── where things go ──────────────────────────────────────────────────── */
  const LINE = { at: 0.79, length: 22 };          // the one under the title: how far down the window, and how many units long. The page has it from here
  // unit: the page's root font size in canvas pixels. Shared with the page so its controls line up with the drawing.
  // Words in the bars keep to the picture: on a tall window the bars are much deeper than the words need.
  const layout = (w, h, dpr = 1) => {
    const unit = dpr * clamp(5.3 + 0.0102 * Math.min(h, w / 1.3) / dpr, 13, 28), edge = Math.round(clamp(0.032 * w, 1.5 * unit, 4 * unit));
    const picH = Math.min(h, Math.round(w / E.ASPECT)), bar = Math.round((h - picH) / 2), foot = bar + picH;
    const inBar = bar > 4.2 * unit, b = Math.min(bar, 9 * unit), head = Math.round(inBar ? bar - 0.5 * b : 1.9 * unit);
    const y = bar + 0.82 * picH, size = Math.max(1.3 * unit, Math.min(0.026 * w, 0.0572 * picH));
    const above = inBar && w < 70 * unit && head > 3.1 * unit;           // in a narrow window the buttons stand above the name of the act, not beside it
    return {
      unit, bar, edge, hair: Math.max(1, Math.round(0.6 * dpr)),
      pic: { x: 0, y: bar, w, h: picH },
      line: Math.round(inBar ? foot + 0.34 * b : h - 3.4 * unit), row: Math.round(inBar ? foot + 0.65 * b : h - 1.9 * unit),
      head, top: Math.min(head, 4.5 * unit), inBar, stacked: inBar && w < 44 * unit,
      tools: above ? Math.max(1.2 * unit, head - 3.2 * unit) : head, room: w - edge - (inBar && !above ? 27 * unit : 0),      // room: where the equation has to end
      rule: { half: LINE.length * unit / w, y: 1 - 2 * LINE.at },       // counted from the middle of the window to its edges
      caption: { x: w / 2, y, size },
      low: bar > 10 * unit ? foot + 1.5 * unit : inBar ? y + 1.9 * size : y - 1.8 * size,     // where a word from the page goes while a caption stands
    };
  };

  // A wide window has no bars to speak of, so the words stand on the picture, which is darkened there: along its foot, and in the corner
  // while that has a name in it. (Shadows of the letters would do as well, but some browsers take a hundred milliseconds for them.)
  const dusk = (ctx, gradient, a, ...rect) => {
    for (let i = 0; i <= 8; i++) gradient.addColorStop(i / 8, `rgba(0,0,0,${(0.62 * a * smooth(1, 0, i / 8)).toFixed(3)})`);
    ctx.fillStyle = gradient; ctx.fillRect(...rect);
  };

  /* ── type ─────────────────────────────────────────────────────────────── */
  // Letters are placed one by one, so that a line can open up slowly while it is read. Kerning is kept.
  const lines = new Map();
  const measure = (ctx, font, text) => {
    const key = `${font}|${text}`;
    if (!lines.has(key)) {
      if (lines.size > 100) lines.clear();
      ctx.font = font;
      const chars = [...text];
      const x = chars.map((c, i) => ctx.measureText(chars.slice(0, i + 1).join('')).width - ctx.measureText(c).width);
      lines.set(key, { chars, x, width: ctx.measureText(text).width, key });
    }
    return lines.get(key);
  };
  const spaced = (ctx, font, text, x, y, tracking, align = 0) => {      // align: 0 left, 0.5 centre
    const l = measure(ctx, font, text), x0 = x - align * (l.width + tracking * (l.chars.length - 1));
    ctx.font = font;
    l.chars.forEach((c, i) => { if (c !== ' ') ctx.fillText(c, x0 + l.x[i] + tracking * i, y); });
    return l;
  };
  // An equation in one line: variables in italics, small letters raised or lowered. Pieces are [font, text, x, y].
  const sums = new Map();
  const equation = (ctx, text, size) => {
    const key = `${size}|${text}`;
    if (!sums.has(key)) {
      let x = 0;
      const pieces = E.mathParts(text).map(([c, raised, lowered, , variable]) => {
        const small = raised || lowered, s = small ? c.replace(/[_{}]/g, '').normalize('NFKC') : c, at = x;
        const font = ctx.font = `${variable || small && /^\p{Ll}$/u.test(s) ? 'italic ' : ''}400 ${((small ? 0.72 : 1) * size).toFixed(1)}px ${SANS}`;
        x += ctx.measureText(s).width; return [font, s, at, (raised ? -0.34 : lowered ? 0.24 : 0) * size];
      });
      sums.set(key, { pieces, width: x });
    }
    return sums.get(key);
  };
  // A soft darkness behind a caption, invisible over a dark picture, enough to read by over most others. Thin letters throw a thin shadow, so
  // where the picture is bright and broken it is thrown by fat ones, and reaches further. A blur can do with a sixteenth of the pixels.
  const halos = new Map(), COARSE = 0.25;
  const halo = (ctx, font, size, line, deep) => {
    const key = font + line.chars.join('').replace(/\d/g, '0');        // in most fonts figures are equally wide, so a number that counts keeps its shadow
    if (!halos.has(key)) {
      if (halos.size > 12) halos.clear();
      const c = document.createElement('canvas'), g = c.getContext('2d'), across = n => Math.ceil(COARSE * (n + 4.8 * size));
      c.width = across(line.width); c.height = across(size);
      g.scale(COARSE, COARSE); g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
      g.shadowColor = '#000'; g.shadowOffsetX = 2 * c.width;             // only the shadow lands on the canvas
      const letters = [line.chars.join(''), -1.5 * c.width / COARSE, 0.5 * c.height / COARSE];
      for (const [blur, fat] of deep ? [[1.6, 0.6], [0.6, 0.12]] : [[0.9, 0], [0.35, 0]]) {
        g.shadowBlur = COARSE * size * blur; g.lineWidth = size * fat;
        if (fat) g.strokeText(...letters); else g.fillText(...letters);
      }
      halos.set(key, c);
    }
    return halos.get(key);
  };
  // One line of what is said (below), in one row or two.
  const caption = (ctx, L, { text, t, length, height, scale, deep }) => {
    const a = smoother(0, 0.8, t) * (1 - smooth(length - 0.7, length, t));
    if (a <= 0) return;
    const x = L.caption.x, size = scale * L.caption.size;
    const font = `300 ${size.toFixed(1)}px ${SANS}`, room = Math.min(29 * L.caption.size, 0.9 * L.pic.w);
    const { width } = measure(ctx, font, text), n = text.length;
    let rows = text.split('\n');
    if (rows.length < 2 && width > room) {                                                 // in two: after a comma or full stop if both parts fit, else near the middle
      const off = i => Math.abs(i - n / 2) - (/[,.]/.test(text[i - 1]) && Math.max(i, n - i) * width / n < room ? n / 4 : 0);
      const cut = [...text.matchAll(/ /g)].reduce((best, { index }) => off(index) < off(best) ? index : best, n);
      rows = [text.slice(0, cut), text.slice(cut + 1)];
    }
    const free = L.inBar ? Infinity : L.line - 0.42 * L.unit - (0.8 + 0.88 * (rows.length - 1)) * size;       // without bars the time line is on the picture too
    const y = Math.min(height ? L.pic.y + height * L.pic.h : L.caption.y, free);
    const tracking = size * (0.002 + 0.02 * (1 - Math.exp(-t / 0.6)) + 0.0012 * t), rise = i => y + (i - 0.35 * (rows.length - 1)) * size * 1.35;
    ctx.globalAlpha = (deep ? 0.7 : 0.6 / scale) * a;
    rows.forEach((row, i) => {                                          // all shadows first: the second would dim the letters of the first row
      const h = halo(ctx, font, size, measure(ctx, font, row), deep), wide = h.width / COARSE + tracking * row.length, tall = h.height / COARSE;
      ctx.drawImage(h, x - wide / 2, rise(i) - tall / 2, wide, tall);   // the letters move apart, and their shadow goes with them
    });
    ctx.globalAlpha = 1; ctx.fillStyle = ink(a);
    rows.forEach((row, i) => spaced(ctx, font, row, x, rise(i), tracking, 0.5));
  };

  /* ── the scale of the picture ─────────────────────────────────────────── */
  // Power of ten at film time T, as measured in the running scenes, gliding to the next act while the two overlap.
  const sizeOf = g => scriptOf(g).size;
  const along = (table, t) => {
    const i = table.findIndex(([at]) => at > t); if (i < 1) return table.at(i)[1];                        // before the first entry, or after the last
    const [[a, x], [b, y]] = table.slice(i - 1, i + 1); return lerp(x, y, (t - a) / (b - a));
  };
  const exponent = T => {
    const S = E.TIMELINE, i = actAt(T), g = S[i], next = S[i + 1], t = T - g.t0;
    const here = along(sizeOf(g) || [[0, sizeOf(S[i - 1]).at(-1)[1]], [g.dur, sizeOf(next)[0][1]]], t);   // "looking up": back to where it began
    return next && sizeOf(next) ? lerp(here, sizeOf(next)[0][1], smooth(next.t0 - next.lead, next.t0, T)) : here;
  };
  // What the counter shows. Whole powers of ten that turn over: the rounded exponent, averaged over 0.7 s.
  let counter;
  const counterAt = T => {
    const fps = 30, n = E.LENGTH * fps, span = 21;
    if (!counter) {
      const whole = i => Math.round(exponent(clamp(i / fps, 0, E.LENGTH)));
      const around = Array.from({ length: n + span }, (_, i) => whole(i - (span - 1) / 2));
      counter = Array.from({ length: n + 1 }, (_, i) => around.slice(i, i + span).reduce((a, b) => a + b) / span);
    }
    const x = clamp(T, 0, E.LENGTH - 1 / fps) * fps, i = Math.floor(x);
    return lerp(counter[i], counter[Math.min(i + 1, n)], x - i);
  };
  const readout = (ctx, L, T, a) => {
    if (a <= 0) return;
    const u = L.unit, size = 1.5 * u, sup = 0.98 * u, y = L.row, right = L.pic.w - L.edge;
    const v = counterAt(T), k = Math.floor(v), f = smooth(0, 1, v - k), [low, high] = [k, k + 1].map(n => String(n).replace('-', '−'));
    ctx.textBaseline = 'middle';
    ctx.font = `300 ${size}px ${SANS}`; const wm = ctx.measureText('m').width, w10 = ctx.measureText('10').width;
    ctx.font = `400 ${sup}px ${SANS}`; const wd = ctx.measureText('0').width;
    const wexp = lerp(low.length, high.length, f) * wd, xe = right - wm - 0.42 * u - wexp;
    for (let c = 0; c < 3; c++) {                                       // each column rolls only if its digit changes
      const p = low.at(-1 - c) ?? '', q = high.at(-1 - c) ?? '', x = xe + wexp - (c + 0.5) * wd, y0 = y - 0.42 * u, step = 1.05 * sup;
      ctx.textAlign = 'center';
      if (p === q) { ctx.fillStyle = ink(a); ctx.fillText(p, x, y0); continue; }
      ctx.fillStyle = ink(a * (1 - f)); ctx.fillText(p, x, y0 + f * step);
      ctx.fillStyle = ink(a * f); ctx.fillText(q, x, y0 - (1 - f) * step);
    }
    ctx.textAlign = 'left'; ctx.fillStyle = ink(a); ctx.font = `300 ${size}px ${SANS}`;
    ctx.fillText('m', right - wm, y); ctx.fillText('10', xe - 0.12 * u - w10, y);
    // The ruler: one tick per power of ten, a taller one at a metre, about the size of whoever is watching.
    const w = Math.round(11 * u), x0 = Math.round(right - 7.2 * u - w), y1 = Math.round(y + 0.28 * u);
    const at = e => Math.round(x0 + w * (TOP - e) / (TOP - BOTTOM));
    ctx.fillStyle = ink(0.34 * a); ctx.fillRect(x0, y1, w + L.hair, L.hair);
    for (let e = BOTTOM; e <= TOP; e++) { const t = Math.round((e === 0 ? 0.42 : e % 5 ? 0.16 : 0.28) * u); ctx.fillRect(at(e), y1 - t, L.hair, t); }
    ctx.fillStyle = ink(a); ctx.fillRect(at(exponent(T)) - L.hair, Math.round(y1 - 0.62 * u), 2 * L.hair, Math.round(0.86 * u));
  };

  /* ── live facts from the simulation ───────────────────────────────────── */
  // An act that cannot say its numbers is reported once and stays silent: that is no reason to stop the film.
  const silent = new WeakSet();
  const ask = (scene, s) => {
    try { return silent.has(scene) ? [] : scene.facts?.(s) || []; } catch (e) { silent.add(scene); console.error(e); return []; }
  };
  let memo = { key: '', act: -1, facts: [] };
  const factsAt = (T, i) => {                                           // at most five times a second, on film time
    const g = E.TIMELINE[i], next = E.TIMELINE[i + 1], scene = E.byId[g.id], key = `${i}:${Math.floor(T * 5)}`;
    const frozen = memo.act === i && next && T > next.t0 - next.lead;   // the act that is leaving is no longer the one in E.info
    if (memo.key !== key && !frozen && E.info && scene?._w) {
      memo = { key, act: i, facts: ask(scene, { ...E.info, t: T - g.t0, T, dur: g.dur, u: clamp((T - g.t0) / g.dur), part: g.part || 'main' }) };
    }
    return memo.act === i ? memo.facts : [];
  };
  // What is said at film time T: captions, and once in every act a number. That one is read from the act while it runs, never typed, because it
  // depends on the machine, and then held, so that its last digit does not flicker while it is read. It is a little smaller than a caption and
  // stands a little lower. 512 × 512 and 128³ are worked out.
  let held;
  const product = text => {
    const factors = text.replace(/(\d+)³/, '$1×$1×$1').split('×');
    return factors.length < 2 ? text : factors.reduce((a, b) => a * b.replace(/,/g, ''), 1).toLocaleString('en');
  };
  const said = T => {
    const i = actAt(T), { lines, number, bright } = scriptOf(E.TIMELINE[i]), t = T - E.TIMELINE[i].t0, due = ([from, to]) => t > from && t < to;
    const say = ([from, to, line], text, scale, height) => ({ line, text, scale, height, t: t - from, length: to - from });
    const told = ([, , text, , count, instead]) => {                    // one that counts is asked again for every picture, and may have other words for when there is nothing to count
      const n = count?.(E.byId[E.TIMELINE[i].id]); return count ? n ? text.replace('#', n) : instead : text;
    };
    const list = lines.filter(due).map(line => ({ ...say(line, told(line), 1, line[3]), deep: bright && !line[3] }));
    if (number && due(number)) {
      const [, , sentence, where, counts] = number;
      if (held?.number !== number || !held.found || counts) held = { number, found: where.exec?.(factsAt(T, i).join('\n'))?.[1] };
      const found = held.found || !where.exec && String(where(t));
      if (found) list.push({ ...say(number, sentence.replace('#', product(found)), 0.8, 0.9), deep: bright });
    } else held = null;
    return list;
  };
  // Is a number told, or does a caption stand in its place, at any time between two moments of the film?
  const taken = (from, to) => {
    const hit = { number: false, caption: false };
    for (const g of E.TIMELINE) {
      const { lines, number } = scriptOf(g), due = line => g.t0 + line[0] < to && g.t0 + line[1] > from;
      hit.number ||= !!number && due(number); hit.caption ||= lines.some(line => !line[3] && due(line));
    }
    return hit;
  };
  // In the lower bar stand three of the facts, without the one that is told in large type.
  const chosen = (facts, { number, bar }) => facts.filter(f => bar ? bar.test(f) : !number?.[3].test?.(f)).slice(0, 3);
  let rooms = [];
  const bar = (ctx, L, facts, T, a) => {
    if (a <= 0) return;
    ctx.font = `400 ${(1.2 * L.unit).toFixed(1)}px ${MONO}`; ctx.textBaseline = 'middle';
    const cw = ctx.measureText('0').width, end = L.pic.w - L.edge - (L.stacked ? 0 : 20 * L.unit);
    let x = L.edge, y = L.row + (L.stacked ? 3 * L.unit : 0);
    rooms = facts.map((fact, k) => E.room(rooms[k], fact, T));
    for (const [k, fact] of facts.entries()) {
      if (x + fact.length * cw > end) break;
      let col = 0;
      for (const word of fact.split(/(\s+)/)) {
        ctx.fillStyle = ink(a * (/\d/.test(word) ? 0.95 : 0.75));        // figures bright, words quiet
        ctx.fillText(word, x + col * cw, y); col += word.length;
      }
      if (L.stacked) y += 1.5 * L.unit; else x += rooms[k].length * cw + 3 * L.unit;
    }
  };

  /* ── everything ───────────────────────────────────────────────────────── */
  const draw = (ctx, w, h, T, { dpr = 1, words = true, alpha = 1, notes = false, export: recorded = false } = {}) => {
    const L = layout(w, h, dpr), S = E.TIMELINE, i = actAt(T), g = S[i], next = S[i + 1], t = T - g.t0, act = scriptOf(g);
    ctx.clearRect(0, 0, w, h);
    // The frame closes to film shape in the first second. A bar that would run over the line under the title closes behind it.
    const over = LINE.at * h > h - L.bar, shut = Math.round(L.bar * smoother(0, over ? 1.8 : 1, T));
    if (shut) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, shut); ctx.fillRect(0, h - shut, w, shut); }
    if (!words) return;
    ctx.fontKerning = 'normal'; ctx.textAlign = 'left';
    // The line under the title. A recording has no page to show it before the film begins. Then act 1 sets fire to it and lets it fall with the letters.
    if (T < 0.3) {
      ctx.fillStyle = ink(0.26 * (recorded ? smooth(-2.8, -1, T) : alpha) * smooth(0.3, 0, T));
      ctx.fillRect(w / 2 * (1 - L.rule.half), Math.round(h / 2 * (1 - L.rule.y)), w * L.rule.half, L.hair);
    }

    // Nothing but light and black until the bang has passed. Then the line grows out of the middle, and at the end it goes back there.
    const grown = smoother(3, 5, T) * (1 - smoother(252.4, 254.6, T)), on = alpha * smooth(3, 4.2, T) * (1 - smooth(253, 254.6, T));
    if (on > 0) {
      const above = L.line - 3 * L.unit;
      if (!L.inBar) dusk(ctx, ctx.createLinearGradient(0, h, 0, above), on, 0, above, w, h - above);
      const k = L.hair, W = w - 2 * L.edge, lo = (w - grown * W) / 2, hi = (w + grown * W) / 2, at = T => L.edge + W * clamp(T / E.LENGTH);
      const run = (x0, x1) => {
        const a = Math.max(x0, lo), b = Math.min(x1, hi);
        if (b > a) ctx.fillRect(Math.round(a), L.line, Math.max(k, Math.round(b - a)), k);
      };
      const tick = (x, up, down, width) => {
        if (x < lo - 1 || x > hi + 1) return;
        ctx.fillRect(Math.round(x - width / 2), L.line - Math.round(up * L.unit), width, Math.round((up + down) * L.unit));
      };
      ctx.fillStyle = ink(0.24 * on); run(L.edge, w - L.edge);
      for (const s of S) tick(at(s.t0) + k / 2, 0.32, 0, k);
      tick(w - L.edge - k / 2, 0.32, 0, k);
      ctx.fillStyle = ink(0.85 * on); run(L.edge, at(T)); tick(at(T), 0.42, 0.42, 2 * k);

      const leave = next ? 1 - smooth(next.t0 - next.lead, next.t0 - 0.35 * next.lead, T) : 1;
      bar(ctx, L, chosen(factsAt(T, i), act), T, on * leave * smooth(0.2, 1, i ? t : t - 3.4));
      // "Looking up" has no size: the readout fades out before it and in again after it.
      const from = i && !sizeOf(S[i - 1]) ? smooth(0, 1, t) : smooth(3.6, 4.8, T);
      const to = next && !sizeOf(next) ? 1 - smooth(next.t0 - next.lead, next.t0, T) : 1;
      if (act.size) readout(ctx, L, T, on * from * to);
    }

    let clear = 0;                                                      // how much of the upper bar the name of the act takes
    const begun = t - (i ? 0.3 : 3.2), shown = g.part ? 0 : alpha * pulse(0, 0.9, 6.6, 7.5, begun);
    if (shown > 0) {                                                    // "3 ── The hole", and beneath it the law that the picture obeys
      const law = E.byId[g.id]?.about?.eq, reach = 18 * L.unit, y = Math.round(L.head - (L.inBar && law ? L.unit : 0));
      if (!L.inBar) dusk(ctx, ctx.createRadialGradient(0, 0, 0, 0, 0, reach), shown, 0, 0, reach, reach);
      const size = 1.5 * L.unit, rule = 2.2 * L.unit * smoother(0, 1.2, begun);
      ctx.textBaseline = 'middle'; ctx.font = `400 ${size.toFixed(1)}px ${SANS}`;
      ctx.fillStyle = ink(0.6 * shown); ctx.fillText(act.n, L.edge, y);
      const x = L.edge + ctx.measureText(act.n).width + 0.7 * L.unit, x1 = x + rule + 0.7 * L.unit;
      ctx.fillStyle = ink(0.4 * shown); ctx.fillRect(Math.round(x), y, Math.round(rule), L.hair);
      ctx.fillStyle = ink(shown); let { width } = spaced(ctx, `400 ${size.toFixed(1)}px ${SANS}`, act.name, x1, y, 0.02 * size);
      if (law) {                                                        // all of it where there is room, if need be smaller, else its first statement
        const fits = [[law, 0.92], [law, 0.67], [law.split(/,\s/)[0], 0.92]].map(([s, k]) => equation(ctx, s, k * size)).find(e => x1 + e.width < L.room);
        ctx.fillStyle = ink(0.85 * shown * smooth(0.5, 1.4, begun));
        for (const [font, s, dx, dy] of fits?.pieces || []) { ctx.font = font; ctx.fillText(s, x1 + dx, y + 2 * L.unit + dy); }
        width = Math.max(width, fits?.width || 0);
      }
      clear = smooth(0, 0.5, shown) * (x1 + width + 2 * L.unit);
    }
    if (notes && on > 0) {                                              // the score, between name and controls, or in a deep bar above them
      const u = L.unit, deep = L.bar > 18 * u, half = Math.min(24 * u, w / 2 - L.edge - (deep ? 0 : 20 * u)), x = w / 2 - half;
      const h = L.inBar ? Math.min(6 * u, 0.72 * L.bar) : 4 * u, y = L.inBar ? L.head - h / 2 - (deep ? 9 * u : 0) : u;
      if (!L.inBar) dusk(ctx, ctx.createLinearGradient(0, 0, 0, 12 * u), 1.3 * on, 0, 0, w, 12 * u);
      if (half > 6 * u) E.notes?.strip(ctx, { x, y, w: 2 * half, h, from: deep ? 0 : clamp((clear - x) / (2 * half), 0, 0.6) }, T, on, u);
    }

    ctx.textBaseline = 'middle';
    for (const line of said(T)) caption(ctx, L, line);
  };
  return Object.assign(draw, { layout, LINE, caption, exponent, ask, said, taken, TOP, BOTTOM });
})();
